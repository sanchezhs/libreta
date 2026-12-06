package com.sanchezhs.libreta.pose;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.ImageFormat;
import android.graphics.Matrix;
import android.graphics.Rect;
import android.media.Image;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaExtractor;
import android.media.MediaCodecList;
import android.media.MediaFormat;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import android.util.Log;

import com.google.mediapipe.framework.image.BitmapImageBuilder;
import com.google.mediapipe.tasks.vision.core.RunningMode;
import com.google.mediapipe.tasks.vision.poselandmarker.PoseLandmarker;
import com.google.mediapipe.tasks.vision.poselandmarker.PoseLandmarkerResult;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CancellationException;

/**
 * Pose landmarks for a whole video file, like openVideo().poses() in
 * app/static/features/skills/analysis/video.js, but decoding the file once, in order,
 * with the phone's hardware decoder (H.264 and HEVC).
 *
 * The browser version seeks to t = k / fps and detects on the frame shown at that time
 * (the last frame that starts at or before t), scaled to 640 px on its long side. This
 * does the same from the decoded stream: a frame is kept until the next one arrives,
 * and every sample time that falls before the next frame uses it.
 */
final class VideoAnalyzer {
    static final int MAX_SIDE = 640;
    private static final int MAX_FAILURES = 20;

    interface Progress { void on(double fraction); }

    private final Context ctx;
    private final Uri uri;
    private final double fps;
    private volatile boolean cancelled = false;

    // the video, upright
    private int width, height, rotation;
    private double duration;

    private PoseLandmarker lm;
    private int failures = 0;

    VideoAnalyzer(Context ctx, Uri uri, double fps) { this.ctx = ctx; this.uri = uri; this.fps = fps; }

    void cancel() { cancelled = true; }

    /** { width, height, duration, delegate, frames: [{ t, pts | null }] } (w, h are the video's). */
    JSONObject run(Progress progress) throws Exception {
        lm = PoseEngine.create(ctx, RunningMode.VIDEO, null);
        try {
            MediaFormat format = probe();
            List<String> decoders = decoders(format);
            if (decoders.isEmpty()) throw new IllegalArgumentException("Este móvil no puede leer este vídeo (" + format.getString(MediaFormat.KEY_MIME) + ")");
            // A decoder that fails before giving any frame (e.g. one that lists a format it
            // can't really do) hands over to the next one, the software decoder last.
            for (int i = 0; ; i++) {
                Decode d = new Decode();
                try {
                    return decode(decoders.get(i), progress, d);
                } catch (IllegalStateException e) {   // CodecException is one too
                    if (d.frames > 0 || i == decoders.size() - 1 || cancelled) throw e;
                    Log.w(TAG, "decoder " + decoders.get(i) + " failed, trying the next one", e);
                    // VIDEO mode needs rising timestamps: a fresh detector for the new start
                    lm.close();
                    lm = PoseEngine.create(ctx, RunningMode.VIDEO, null);
                }
            }
        } finally {
            if (lm != null) lm.close();
        }
    }

    private static final String TAG = "LibretaPose";
    private static final class Decode { int frames = 0; }

    /** The video track's format, with the upright size, rotation and duration read. */
    private MediaFormat probe() throws Exception {
        MediaExtractor ex = new MediaExtractor();
        try {
            ex.setDataSource(ctx, uri, null);
            for (int i = 0; i < ex.getTrackCount(); i++) {
                MediaFormat f = ex.getTrackFormat(i);
                String mime = f.getString(MediaFormat.KEY_MIME);
                if (mime != null && mime.startsWith("video/")) { track = i; readSize(f); return f; }
            }
            throw new IllegalArgumentException("El archivo no tiene vídeo");
        } finally { ex.release(); }
    }

    private int track = -1;

    /** Decoders able to play this format (profile included): hardware first, software last. */
    private static List<String> decoders(MediaFormat format) {
        String mime = format.getString(MediaFormat.KEY_MIME);
        MediaFormat f = new MediaFormat(format);
        f.setString(MediaFormat.KEY_FRAME_RATE, null);   // findDecoderForFormat rejects it on old versions
        List<String> hw = new ArrayList<>(), sw = new ArrayList<>();
        for (MediaCodecInfo info : new MediaCodecList(MediaCodecList.REGULAR_CODECS).getCodecInfos()) {
            if (info.isEncoder()) continue;
            for (String type : info.getSupportedTypes()) {
                if (!type.equalsIgnoreCase(mime)) continue;
                boolean ok;
                try { ok = info.getCapabilitiesForType(type).isFormatSupported(f); } catch (RuntimeException e) { ok = false; }
                if (!ok) continue;
                boolean soft = Build.VERSION.SDK_INT >= 29 ? info.isSoftwareOnly()
                    : info.getName().startsWith("OMX.google.") || info.getName().startsWith("c2.android.");
                (soft ? sw : hw).add(info.getName());
            }
        }
        hw.addAll(sw);
        if (hw.isEmpty()) {
            // the check can be stricter than the decoders: then try them all (hardware first)
            for (MediaCodecInfo info : new MediaCodecList(MediaCodecList.REGULAR_CODECS).getCodecInfos())
                if (!info.isEncoder()) for (String type : info.getSupportedTypes())
                    if (type.equalsIgnoreCase(mime)) hw.add(info.getName());
        }
        return hw;
    }

    private JSONObject decode(String name, Progress progress, Decode d) throws Exception {
        MediaExtractor ex = new MediaExtractor();
        MediaCodec codec = null;
        try {
            ex.setDataSource(ctx, uri, null);
            ex.selectTrack(track);
            MediaFormat format = ex.getTrackFormat(track);
            codec = MediaCodec.createByCodecName(name);
            format.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible);
            codec.configure(format, null, null, 0);
            codec.start();
            decoderName = name;

            JSONArray frames = new JSONArray();
            int n = (int) Math.floor(duration * fps);
            int k = 0;                        // next sample: t = min(k / fps, duration - 0.001)
            Bitmap held = null;               // the last decoded frame, upright and scaled
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            boolean inputDone = false, outputDone = false;

            while (!outputDone && k <= n) {
                if (cancelled) throw new CancellationException("Cancelado");
                if (!inputDone) {
                    int in = codec.dequeueInputBuffer(10_000);
                    if (in >= 0) {
                        ByteBuffer buf = codec.getInputBuffer(in);
                        int size = ex.readSampleData(buf, 0);
                        if (size < 0) {
                            codec.queueInputBuffer(in, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                            inputDone = true;
                        } else {
                            codec.queueInputBuffer(in, 0, size, ex.getSampleTime(), 0);
                            ex.advance();
                        }
                    }
                }
                int out = codec.dequeueOutputBuffer(info, 10_000);
                if (out == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) { colors(codec.getOutputFormat()); continue; }
                if (out < 0) continue;
                d.frames++;
                if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) outputDone = true;
                if (info.size == 0 && outputDone) { codec.releaseOutputBuffer(out, false); break; }
                double pts = info.presentationTimeUs / 1e6;
                // samples before this frame show the previous one (or this, if it is the first)
                if (sample(k, n) < pts) {
                    Bitmap use = held;
                    if (use == null) use = held = frame(codec, out);
                    while (k <= n && sample(k, n) < pts) { frames.put(detect(use, sample(k, n))); k++; progress.on((double) k / (n + 1)); }
                }
                // keep this frame for the samples until the next one (skip the work when none can need it)
                if (k <= n && sample(k, n) < pts + 0.25) {
                    if (held != null) held.recycle();
                    held = frame(codec, out);
                } else if (held != null) { held.recycle(); held = null; }
                codec.releaseOutputBuffer(out, false);
            }
            // the samples after the last frame show the last frame
            while (k <= n && held != null) { frames.put(detect(held, sample(k, n))); k++; }
            if (held != null) held.recycle();
            progress.on(1);

            JSONObject res = new JSONObject();
            res.put("width", width);
            res.put("height", height);
            res.put("duration", duration);
            res.put("delegate", PoseEngine.delegate());
            res.put("decoder", decoderName);
            res.put("frames", frames);
            return res;
        } finally {
            if (codec != null) { try { codec.stop(); } catch (Exception ignored) {} codec.release(); }
            ex.release();
        }
    }

    private String decoderName = null;

    // How the decoder's YUV maps to RGB: matrix coefficients and range (from its output format).
    private double kr = 0.2126, kb = 0.0722;   // BT.709, what phones record in SDR
    private boolean fullRange = false;

    private void colors(MediaFormat f) {
        int std = f.containsKey(MediaFormat.KEY_COLOR_STANDARD) ? f.getInteger(MediaFormat.KEY_COLOR_STANDARD) : 0;
        if (std == MediaFormat.COLOR_STANDARD_BT2020) { kr = 0.2627; kb = 0.0593; }
        else if (std == MediaFormat.COLOR_STANDARD_BT601_PAL || std == MediaFormat.COLOR_STANDARD_BT601_NTSC) { kr = 0.299; kb = 0.114; }
        else { kr = 0.2126; kb = 0.0722; }
        fullRange = f.containsKey(MediaFormat.KEY_COLOR_RANGE)
            && f.getInteger(MediaFormat.KEY_COLOR_RANGE) == MediaFormat.COLOR_RANGE_FULL;
    }

    private double sample(int k, int n) { return Math.min(k / fps, duration - 0.001); }

    private void readSize(MediaFormat format) {
        MediaMetadataRetriever r = new MediaMetadataRetriever();
        try {
            r.setDataSource(ctx, uri);
            rotation = parse(r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION));
            int w = parse(r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH));
            int h = parse(r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT));
            if (w == 0) { w = format.getInteger(MediaFormat.KEY_WIDTH); h = format.getInteger(MediaFormat.KEY_HEIGHT); }
            boolean side = rotation == 90 || rotation == 270;
            width = side ? h : w;
            height = side ? w : h;
            long ms = parse(r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION));
            duration = ms > 0 ? ms / 1000.0 : format.getLong(MediaFormat.KEY_DURATION) / 1e6;
        } finally {
            try { r.release(); } catch (Exception ignored) {}
        }
    }

    private static int parse(String s) {
        try { return s == null ? 0 : Integer.parseInt(s.trim()); } catch (NumberFormatException e) { return 0; }
    }

    /** One detection, like the browser's: a broken graph gets a fresh detector, the frame counts as "no pose". */
    private JSONObject detect(Bitmap bmp, double t) throws JSONException {
        JSONObject f = new JSONObject();
        f.put("t", Math.round(t * 1000) / 1000.0);
        JSONArray pts = null;
        try {
            PoseLandmarkerResult r = lm.detectForVideo(new BitmapImageBuilder(bmp).build(), Math.round(t * 1000) + 1);
            pts = PoseEngine.points(r);
        } catch (RuntimeException e) {
            if (++failures > MAX_FAILURES) throw e;
            try { lm.close(); } catch (Exception ignored) {}
            lm = PoseEngine.create(ctx, RunningMode.VIDEO, null);
        }
        f.put("pts", pts == null ? JSONObject.NULL : pts);
        return f;
    }

    /** The decoded frame as an upright ARGB bitmap, at most MAX_SIDE px on its long side. */
    private Bitmap frame(MediaCodec codec, int index) {
        Image img = codec.getOutputImage(index);
        if (img == null) throw new IllegalStateException("El decodificador no da imágenes");
        try {
            Rect crop = img.getCropRect();
            int cw = crop.width(), ch = crop.height();
            double scale = Math.min(1.0, (double) MAX_SIDE / Math.max(cw, ch));
            int ow = (int) Math.round(cw * scale), oh = (int) Math.round(ch * scale);
            Bitmap bmp = Bitmap.createBitmap(yuvToArgb(img, crop, ow, oh, kr, kb, fullRange), ow, oh, Bitmap.Config.ARGB_8888);
            if (rotation == 0) return bmp;
            Matrix m = new Matrix();
            m.postRotate(rotation);
            Bitmap up = Bitmap.createBitmap(bmp, 0, 0, ow, oh, m, true);
            bmp.recycle();
            return up;
        } finally { img.close(); }
    }

    /**
     * YUV 4:2:0 → ARGB, scaled to ow × oh: luma bilinear (like a canvas drawImage),
     * chroma nearest. kr, kb: the matrix (BT.709, 601, 2020). 8-bit frames, or 10-bit
     * P010 (HDR videos: 16 bits a sample, the value in the top bits; its high byte is
     * the 8-bit value, with no tone mapping, as ffmpeg/OpenCV read them in the calibration).
     */
    static int[] yuvToArgb(Image img, Rect crop, int ow, int oh, double kr, double kb, boolean full) {
        Image.Plane[] p = img.getPlanes();
        int hi = img.getFormat() == ImageFormat.YCBCR_P010 ? 1 : 0;   // little-endian: high byte second
        double kg = 1 - kr - kb;
        double ys = full ? 1 : 255.0 / 219, y0off = full ? 0 : 16, cs = full ? 1 : 255.0 / 224;
        double rv = 2 * (1 - kr) * cs, bu = 2 * (1 - kb) * cs;
        double gu = bu * kb / kg, gv = rv * kr / kg;
        ByteBuffer Y = p[0].getBuffer(), U = p[1].getBuffer(), V = p[2].getBuffer();
        int yRow = p[0].getRowStride(), yPix = p[0].getPixelStride();
        int uRow = p[1].getRowStride(), uPix = p[1].getPixelStride();
        int vRow = p[2].getRowStride(), vPix = p[2].getPixelStride();
        int cw = crop.width(), ch = crop.height(), x0 = crop.left, y0 = crop.top;
        double sx = (double) cw / ow, sy = (double) ch / oh;
        int[] out = new int[ow * oh];
        for (int y = 0; y < oh; y++) {
            double fy = Math.max(0, Math.min(ch - 1.001, (y + 0.5) * sy - 0.5));
            int iy = (int) fy; double dy = fy - iy;
            int r0 = (y0 + iy) * yRow, r1 = (y0 + iy + 1) * yRow;
            int cy = (y0 + (int) ((y + 0.5) * sy)) / 2;
            for (int x = 0; x < ow; x++) {
                double fx = Math.max(0, Math.min(cw - 1.001, (x + 0.5) * sx - 0.5));
                int ix = (int) fx; double dx = fx - ix;
                int c0 = (x0 + ix) * yPix, c1 = (x0 + ix + 1) * yPix;
                double l = (Y.get(r0 + c0 + hi) & 0xff) * (1 - dx) * (1 - dy) + (Y.get(r0 + c1 + hi) & 0xff) * dx * (1 - dy)
                    + (Y.get(r1 + c0 + hi) & 0xff) * (1 - dx) * dy + (Y.get(r1 + c1 + hi) & 0xff) * dx * dy;
                int cx = (x0 + (int) ((x + 0.5) * sx)) / 2;
                double u = (U.get(cy * uRow + cx * uPix + hi) & 0xff) - 128, v = (V.get(cy * vRow + cx * vPix + hi) & 0xff) - 128;
                double c = ys * (l - y0off);
                int r = clamp(c + rv * v), g = clamp(c - gu * u - gv * v), b = clamp(c + bu * u);
                out[y * ow + x] = 0xff000000 | (r << 16) | (g << 8) | b;
            }
        }
        return out;
    }

    private static int clamp(double v) { return v < 0 ? 0 : v > 255 ? 255 : (int) v; }

    /** A small upright JPEG of the frame at t seconds, as a data URL. */
    static String thumb(Context ctx, Uri uri, double t, int size) throws Exception {
        MediaMetadataRetriever r = new MediaMetadataRetriever();
        try {
            r.setDataSource(ctx, uri);
            int rot = parse(r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION));
            int w = parse(r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH));
            int h = parse(r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT));
            Bitmap b = r.getFrameAtTime(Math.round(t * 1e6), MediaMetadataRetriever.OPTION_CLOSEST_SYNC);
            if (b == null) return null;
            // Some Android versions rotate the frame, some don't: rotate if it isn't upright yet.
            boolean side = rot == 90 || rot == 270;
            boolean uprightLandscape = side ? h > w : w > h;
            if (rot != 0 && (b.getWidth() > b.getHeight()) != uprightLandscape) {
                Matrix m = new Matrix();
                m.postRotate(rot);
                b = Bitmap.createBitmap(b, 0, 0, b.getWidth(), b.getHeight(), m, true);
            }
            double s = (double) size / Math.max(b.getWidth(), b.getHeight());
            Bitmap small = Bitmap.createScaledBitmap(b, Math.max(1, (int) Math.round(b.getWidth() * s)),
                Math.max(1, (int) Math.round(b.getHeight() * s)), true);
            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
            small.compress(Bitmap.CompressFormat.JPEG, 70, bos);
            return "data:image/jpeg;base64," + android.util.Base64.encodeToString(bos.toByteArray(), android.util.Base64.NO_WRAP);
        } finally {
            try { r.release(); } catch (Exception ignored) {}
        }
    }
}
