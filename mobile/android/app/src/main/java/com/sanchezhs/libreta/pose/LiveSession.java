package com.sanchezhs.libreta.pose;

import android.annotation.SuppressLint;
import android.content.ContentValues;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Matrix;
import android.net.Uri;
import android.os.Build;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.util.Log;
import android.util.Size;
import android.view.ViewGroup;
import android.webkit.WebView;

import androidx.appcompat.app.AppCompatActivity;
import androidx.camera.core.CameraSelector;
import androidx.camera.core.ImageAnalysis;
import androidx.camera.core.ImageProxy;
import androidx.camera.core.Preview;
import androidx.camera.core.resolutionselector.AspectRatioStrategy;
import androidx.camera.core.resolutionselector.ResolutionSelector;
import androidx.camera.core.resolutionselector.ResolutionStrategy;
import androidx.camera.lifecycle.ProcessCameraProvider;
import androidx.camera.video.FallbackStrategy;
import androidx.camera.video.MediaStoreOutputOptions;
import androidx.camera.video.Quality;
import androidx.camera.video.QualitySelector;
import androidx.camera.video.Recorder;
import androidx.camera.video.Recording;
import androidx.camera.video.VideoCapture;
import androidx.camera.video.VideoRecordEvent;
import androidx.camera.view.PreviewView;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.google.mediapipe.framework.image.BitmapImageBuilder;
import com.google.mediapipe.tasks.vision.core.RunningMode;
import com.google.mediapipe.tasks.vision.poselandmarker.PoseLandmarker;

import org.json.JSONArray;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;

/**
 * The camera, live: a preview under the (transparent) WebView, pose landmarks of
 * every frame it can keep up with, and, once started, a recording to the gallery
 * (Movies/Libreta or the folder chosen in Ajustes, H.264, no sound) so a hold can be reviewed over its video later.
 *
 * Pose times: before recording, seconds since the preview opened; while recording,
 * seconds of the video (from CameraX's recorded duration), so holds found live
 * point at the right moment of the file.
 */
final class LiveSession {
    private static final String TAG = "LibretaPose";

    interface Sink { void pose(JSObject frame); void status(JSObject status); }

    private final AppCompatActivity activity;
    private final WebView webView;
    private final Sink sink;
    private final boolean front;
    private final ExecutorService analysis = Executors.newSingleThreadExecutor();

    private PreviewView previewView;
    private androidx.camera.core.Camera camera;
    private Float zoom = null;   // asked before the camera was ready
    private android.graphics.drawable.Drawable webBackground;
    private ProcessCameraProvider provider;
    private Recorder recorder;
    private Recording recording;
    private PoseLandmarker lm;
    private volatile boolean closed = false;

    private final long openedNs = SystemClock.elapsedRealtimeNanos();
    private volatile long recordOffsetNs = -1;   // elapsedRealtime at the video's t = 0 (best estimate)
    private volatile boolean recordingStarted = false;
    private volatile boolean paused = false;      // the video doesn't advance while paused
    private long pausedAtNs = 0;
    private final int bitrate;                    // bits/s for the video; 0 = CameraX's choice
    private long lastTsMs = -1;
    private volatile int frameW, frameH;
    private String fileName;
    private Uri fileUri;
    private Consumer<JSObject> onFinalized;

    LiveSession(AppCompatActivity activity, WebView webView, boolean front, int bitrate, Sink sink) {
        this.activity = activity; this.webView = webView; this.front = front; this.bitrate = bitrate; this.sink = sink;
    }

    /** Opens the camera; done(null) when the preview runs, done(message) if it can't. */
    void open(Consumer<String> done) {
        activity.runOnUiThread(() -> {
            previewView = new PreviewView(activity);
            previewView.setScaleType(PreviewView.ScaleType.FIT_CENTER);
            previewView.setImplementationMode(PreviewView.ImplementationMode.COMPATIBLE);
            ViewGroup parent = (ViewGroup) webView.getParent();
            parent.addView(previewView, 0, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            webBackground = webView.getBackground();
            webView.setBackgroundColor(Color.TRANSPARENT);

            var future = ProcessCameraProvider.getInstance(activity);
            future.addListener(() -> {
                try {
                    provider = future.get();
                    bind();
                    done.accept(null);
                } catch (Exception e) {
                    Log.e(TAG, "camera", e);
                    close();
                    done.accept(e.getMessage() != null ? e.getMessage() : e.toString());
                }
            }, ContextCompat.getMainExecutor(activity));
        });
    }

    private void bind() {
        // the same 16:9 view of the scene for the preview, the analysis and the video
        AspectRatioStrategy ratio = AspectRatioStrategy.RATIO_16_9_FALLBACK_AUTO_STRATEGY;
        Preview preview = new Preview.Builder()
            .setResolutionSelector(new ResolutionSelector.Builder().setAspectRatioStrategy(ratio).build())
            .build();
        preview.setSurfaceProvider(previewView.getSurfaceProvider());

        // ~640 px on the long side, like the file analysis
        ImageAnalysis analyzer = new ImageAnalysis.Builder()
            .setResolutionSelector(new ResolutionSelector.Builder().setAspectRatioStrategy(ratio)
                .setResolutionStrategy(new ResolutionStrategy(new Size(640, 360), ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER))
                .build())
            .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
            .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_RGBA_8888)
            .build();
        lm = PoseEngine.create(activity, RunningMode.LIVE_STREAM, b -> b
            .setResultListener((result, input) -> {
                if (closed) return;
                JSONArray pts = PoseEngine.points(result);
                JSObject f = new JSObject();
                double t = seconds(result.timestampMs() * 1_000_000L);
                f.put("t", t);
                f.put("w", frameW);
                f.put("h", frameH);
                f.put("pts", pts == null ? org.json.JSONObject.NULL : pts);
                // frames from before the video's first one, or while paused, aren't in it
                f.put("rec", recordingStarted && !paused && t >= 0);
                f.put("mirrored", front);
                sink.pose(f);
            })
            .setErrorListener((e) -> Log.w(TAG, "live detection", e)));
        analyzer.setAnalyzer(analysis, this::analyze);

        Recorder.Builder rb = new Recorder.Builder()
            .setQualitySelector(QualitySelector.from(Quality.FHD, FallbackStrategy.lowerQualityOrHigherThan(Quality.SD)));
        if (bitrate > 0) rb.setTargetVideoEncodingBitRate(bitrate);
        recorder = rb.build();
        VideoCapture<Recorder> video = VideoCapture.withOutput(recorder);

        provider.unbindAll();
        CameraSelector lens = front ? CameraSelector.DEFAULT_FRONT_CAMERA : CameraSelector.DEFAULT_BACK_CAMERA;
        camera = provider.bindToLifecycle(activity, lens, preview, analyzer, video);
        if (zoom != null) setZoom(zoom);
    }

    private double seconds(long elapsedNs) {
        long base = recordingStarted && recordOffsetNs > 0 ? recordOffsetNs : openedNs;
        return Math.round((elapsedNs - base) / 1e6) / 1000.0;
    }

    private void analyze(ImageProxy image) {
        try {
            if (closed || lm == null) return;
            long ts = SystemClock.elapsedRealtimeNanos() / 1_000_000L;   // the same clock as the recording's
            if (ts <= lastTsMs) return;                                  // LIVE_STREAM needs rising times
            lastTsMs = ts;
            Bitmap bmp = image.toBitmap();
            int rot = image.getImageInfo().getRotationDegrees();
            if (rot != 0) {
                Matrix m = new Matrix();
                m.postRotate(rot);
                Bitmap up = Bitmap.createBitmap(bmp, 0, 0, bmp.getWidth(), bmp.getHeight(), m, true);
                bmp.recycle();
                bmp = up;
            }
            // at most 640 px on the long side, as the file analysis (and the calibration)
            int big = Math.max(bmp.getWidth(), bmp.getHeight());
            if (big > VideoAnalyzer.MAX_SIDE) {
                double k = (double) VideoAnalyzer.MAX_SIDE / big;
                Bitmap small = Bitmap.createScaledBitmap(bmp, (int) Math.round(bmp.getWidth() * k), (int) Math.round(bmp.getHeight() * k), true);
                bmp.recycle();
                bmp = small;
            }
            frameW = bmp.getWidth();
            frameH = bmp.getHeight();
            lm.detectAsync(new BitmapImageBuilder(bmp).build(), ts);
        } catch (RuntimeException e) {
            Log.w(TAG, "live frame", e);
        } finally {
            image.close();
        }
    }

    /** Starts recording to the gallery; done(null) when it records, done(message) if it can't. */
    @SuppressLint("MissingPermission")   // no audio: only the camera permission is needed
    void record(String folder, Consumer<String> done) {
        activity.runOnUiThread(() -> {
            try {
                fileName = "libreta_" + new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(new Date());
                ContentValues cv = new ContentValues();
                cv.put(MediaStore.Video.Media.DISPLAY_NAME, fileName + ".mp4");
                cv.put(MediaStore.Video.Media.MIME_TYPE, "video/mp4");
                if (Build.VERSION.SDK_INT >= 29) cv.put(MediaStore.Video.Media.RELATIVE_PATH, folder);
                MediaStoreOutputOptions out = new MediaStoreOutputOptions.Builder(activity.getContentResolver(),
                    MediaStore.Video.Media.EXTERNAL_CONTENT_URI).setContentValues(cv).build();
                boolean[] answered = { false };
                recording = recorder.prepareRecording(activity, out).start(ContextCompat.getMainExecutor(activity), (ev) -> {
                    if (ev instanceof VideoRecordEvent.Start) {
                        recordOffsetNs = SystemClock.elapsedRealtimeNanos();
                        recordingStarted = true;
                        if (!answered[0]) { answered[0] = true; done.accept(null); }
                    } else if (ev instanceof VideoRecordEvent.Finalize) {
                        VideoRecordEvent.Finalize fin = (VideoRecordEvent.Finalize) ev;
                        boolean ok = !fin.hasError() || fin.getError() == VideoRecordEvent.Finalize.ERROR_SOURCE_INACTIVE;
                        fileUri = ok ? fin.getOutputResults().getOutputUri() : null;
                        if (!ok) Log.w(TAG, "recording failed: " + fin.getError(), fin.getCause());
                        if (!answered[0]) { answered[0] = true; done.accept("No se pudo grabar (" + fin.getError() + ")"); }
                        long durNs = fin.getRecordingStats().getRecordedDurationNanos();
                        JSObject res = new JSObject();
                        if (fileUri != null && fileUri != Uri.EMPTY) {
                            JSObject v = new JSObject();
                            v.put("uri", fileUri.toString());
                            v.put("name", fileName + ".mp4");
                            v.put("duration", durNs / 1e9);
                            res.put("video", v);
                        }
                        Consumer<JSObject> cb = onFinalized;
                        onFinalized = null;
                        if (cb != null) cb.accept(res);
                    } else if (ev instanceof VideoRecordEvent.Pause) {
                        paused = true;
                        pausedAtNs = SystemClock.elapsedRealtimeNanos();
                    } else if (ev instanceof VideoRecordEvent.Resume) {
                        // the video's clock stood still: its t = 0 moves later by the pause
                        if (recordOffsetNs > 0) recordOffsetNs += SystemClock.elapsedRealtimeNanos() - pausedAtNs;
                        paused = false;
                    } else if (ev instanceof VideoRecordEvent.Status) {
                        if (paused) return;   // the recorded time doesn't move: no estimate
                        // the video's t = 0, as well as it can be known: now − what it has recorded
                        // (the event can only arrive late, so the earliest estimate is the best)
                        long est = SystemClock.elapsedRealtimeNanos() - ev.getRecordingStats().getRecordedDurationNanos();
                        if (recordOffsetNs < 0 || est < recordOffsetNs) recordOffsetNs = est;
                    }
                });
            } catch (Exception e) {
                Log.e(TAG, "record", e);
                done.accept(e.getMessage() != null ? e.getMessage() : e.toString());
            }
        });
    }

    /** Stops the recording (if any) and the camera; done({ video? }) once the file is complete. */
    void stop(Consumer<JSObject> done) {
        activity.runOnUiThread(() -> {
            if (recording != null) {
                onFinalized = (res) -> { close(); done.accept(res); };
                recording.stop();
                recording = null;
            } else {
                close();
                done.accept(new JSObject());
            }
        });
    }

    private void close() {
        if (closed) return;
        closed = true;
        activity.runOnUiThread(() -> {
            if (provider != null) provider.unbindAll();
            if (previewView != null) ((ViewGroup) previewView.getParent()).removeView(previewView);
            webView.setBackground(webBackground);
        });
        analysis.execute(() -> { if (lm != null) { lm.close(); lm = null; } });
        analysis.shutdown();
    }

    boolean isRecording() { return recording != null; }

    /** Pause or resume the recording (the camera and the landmarks keep going). */
    boolean pause(boolean on) {
        Recording r = recording;
        if (r == null) return false;
        activity.runOnUiThread(() -> { if (on) r.pause(); else r.resume(); });
        return true;
    }

    /**
     * The camera's zoom range: { min, max, zoom }. Below 1 is the ultra-wide lens
     * (0.6× in the camera app), on phones that have one and let apps use it.
     */
    JSObject zoomInfo() {
        float[] r = zoomRange();
        JSObject z = new JSObject();
        z.put("min", r[0]); z.put("max", r[1]); z.put("zoom", r[2]);
        return z;
    }

    /** [min, max, current] zoom ratio. */
    private float[] zoomRange() {
        float min = 1f, max = 1f, now = zoom != null ? zoom : 1f;
        if (camera != null) {
            androidx.camera.core.ZoomState st = camera.getCameraInfo().getZoomState().getValue();
            if (st != null) { min = st.getMinZoomRatio(); max = st.getMaxZoomRatio(); now = st.getZoomRatio(); }
            else if (Build.VERSION.SDK_INT >= 30) {
                android.util.Range<Float> r = androidx.camera.camera2.interop.Camera2CameraInfo.from(camera.getCameraInfo())
                    .getCameraCharacteristic(android.hardware.camera2.CameraCharacteristics.CONTROL_ZOOM_RATIO_RANGE);
                if (r != null) { min = r.getLower(); max = r.getUpper(); }
            }
        }
        return new float[] { min, max, now };
    }

    /** Zoom to `ratio` (clamped to the range), now or as soon as the camera is ready. */
    void setZoom(float ratio) {
        zoom = ratio;
        activity.runOnUiThread(() -> {
            if (camera == null) return;
            float[] z = zoomRange();
            float r = Math.max(z[0], Math.min(z[1], ratio));
            camera.getCameraControl().setZoomRatio(r);
        });
    }
}
