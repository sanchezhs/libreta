package com.sanchezhs.libreta.pose;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.provider.MediaStore;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.PermissionState;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.getcapacitor.annotation.ActivityCallback;
import androidx.activity.result.PickVisualMediaRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CancellationException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Pose detection with MediaPipe, on the phone (JS: app/static/platform/pose.js).
 *   pickVideos()                    → { videos: [{ uri, name, lastModified, size }] } (asks once
 *                                     to read the gallery, for the videos' real names)
 *   analyzeVideo({ uri, fps })      → { width, height, duration, delegate, frames: [{ t, pts }] }
 *                                     with "progress" events { fraction }; cancel() stops it
 *   thumb({ uri, t, size })         → { url } (a JPEG data URL)
 *   clip({ uri, start, end, name, shortSide?, bitrate? })
 *                                   → { path, bytes, existed }: [start, end] s of the video as a
 *                                     clip of the app's own, clips/name (Clipper)
 *   clips()                         → { clips: [{ name, path, bytes }] } the ones kept here
 *   deleteClip({ name })            removes one (once the server has it)
 * Live (LiveSession): the camera under the page, landmarks as "pose" events
 *   { t, w, h, pts, rec, mirrored }.
 *   startLive({ lens: "back" | "front", zoom? }) → { min, max, zoom } when the preview runs
 *                                   (asks for the camera); min < 1: an ultra-wide lens
 *   setZoom({ zoom })               → { min, max, zoom }
 *   bitrate (startLive): the video's bits per second (0 or none: CameraX's choice)
 *   pauseRecording() / resumeRecording(): the video skips the paused time; meanwhile
 *                                     "pose" events keep coming with rec: false
 *   record({ folder? })             → when the video records (t then counts from its start);
 *                                     folder: "Movies/Libreta" (default), "DCIM/Camera"…
 *   stopLive()                      → { video?: { uri, name, duration } } once the file is complete
 *   Going to the background stops it too, with a "stopped" event { video? }.
 */
@CapacitorPlugin(name = "Pose", permissions = {
    @Permission(alias = "camera", strings = { Manifest.permission.CAMERA }),
    // the gallery needs it only up to Android 9 (the manifest asks for it only there)
    @Permission(alias = "storage", strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE }),
    // reading the gallery: only to know the real name of a video picked in the photo picker
    @Permission(alias = "videos", strings = { Manifest.permission.READ_MEDIA_VIDEO }),
    @Permission(alias = "videosOld", strings = { Manifest.permission.READ_EXTERNAL_STORAGE }),
})
public class PosePlugin extends Plugin {
    private final ExecutorService work = Executors.newSingleThreadExecutor();
    private volatile VideoAnalyzer running = null;

    private static String videosAlias() { return Build.VERSION.SDK_INT >= 33 ? "videos" : "videosOld"; }

    /**
     * The gallery's photo picker, as the web app's file input opened. It names a video by its
     * gallery id ("1000021797.mp4"), which changes with the phone; holds are keyed by the real
     * name ("20261206_093928"), so the app asks once to read the gallery, to look it up. Without
     * that (denied, or only some videos allowed), the Files app's picker, which gives the name.
     */
    @PluginMethod
    public void pickVideos(PluginCall call) {
        if (getPermissionState(videosAlias()) != PermissionState.GRANTED) {
            requestPermissionForAlias(videosAlias(), call, "videosAnswered");
            return;
        }
        openPicker(call);
    }

    @PermissionCallback
    private void videosAnswered(PluginCall call) { openPicker(call); }

    private void openPicker(PluginCall call) {
        Intent i;
        if (getPermissionState(videosAlias()) == PermissionState.GRANTED) {
            i = new ActivityResultContracts.PickMultipleVisualMedia().createIntent(getContext(),
                new PickVisualMediaRequest.Builder()
                    .setMediaType(ActivityResultContracts.PickVisualMedia.VideoOnly.INSTANCE).build());
        } else {
            i = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType("video/*")
                .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        }
        startActivityForResult(call, i, "picked");
    }

    @ActivityCallback
    private void picked(PluginCall call, ActivityResult result) {
        JSArray videos = new JSArray();
        Intent data = result.getData();
        if (result.getResultCode() == Activity.RESULT_OK && data != null) {
            List<Uri> uris = new ArrayList<>();
            ClipData clip = data.getClipData();
            if (clip != null) for (int i = 0; i < clip.getItemCount(); i++) uris.add(clip.getItemAt(i).getUri());
            else if (data.getData() != null) uris.add(data.getData());
            for (Uri u : uris) videos.put(describe(u));
        }
        JSObject res = new JSObject();
        res.put("videos", videos);
        call.resolve(res);
    }

    private JSObject describe(Uri uri) {
        JSObject v = new JSObject();
        v.put("uri", uri.toString());
        String name = uri.getLastPathSegment();
        long modified = 0, size = 0;
        try (Cursor c = getContext().getContentResolver().query(uri, null, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int n = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                int s = c.getColumnIndex(OpenableColumns.SIZE);
                int m = c.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED);
                if (n >= 0 && !c.isNull(n)) name = c.getString(n);
                if (s >= 0 && !c.isNull(s)) size = c.getLong(s);
                if (m < 0) m = c.getColumnIndex(MediaStore.MediaColumns.DATE_TAKEN);   // the photo picker's
                if (m >= 0 && !c.isNull(m)) modified = c.getLong(m);
            }
        } catch (Exception ignored) {}
        // the photo picker's name is the gallery id: the real one from the gallery
        String id = uri.getLastPathSegment();
        if (id != null && id.matches("\\d+") && name != null && name.startsWith(id + ".")) {
            try (Cursor c = getContext().getContentResolver().query(
                    MediaStore.Video.Media.EXTERNAL_CONTENT_URI, new String[] { MediaStore.MediaColumns.DISPLAY_NAME },
                    MediaStore.MediaColumns._ID + " = ?", new String[] { id }, null)) {
                if (c != null && c.moveToFirst() && !c.isNull(0)) name = c.getString(0);
            } catch (Exception ignored) {}
        }
        v.put("name", name);
        v.put("lastModified", modified);
        v.put("size", size);
        return v;
    }

    @PluginMethod
    public void analyzeVideo(PluginCall call) {
        String uri = call.getString("uri");
        if (uri == null) { call.reject("Falta el vídeo"); return; }
        double fps = call.getDouble("fps", 10.0);
        VideoAnalyzer a = new VideoAnalyzer(getContext(), Uri.parse(uri), fps);
        work.execute(() -> {
            running = a;
            try {
                long[] last = { 0 };
                JSONObject res = a.run((f) -> {
                    long now = System.currentTimeMillis();
                    if (now - last[0] < 200 && f < 1) return;
                    last[0] = now;
                    JSObject ev = new JSObject();
                    ev.put("uri", uri);
                    ev.put("fraction", f);
                    notifyListeners("progress", ev);
                });
                call.resolve(JSObject.fromJSONObject(res));
            } catch (CancellationException e) {
                call.reject("Cancelado", "CANCELLED");
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : e.toString(), "FAILED", e);
            } finally {
                running = null;
            }
        });
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        VideoAnalyzer a = running;
        if (a != null) a.cancel();
        call.resolve();
    }

    @PluginMethod
    public void thumb(PluginCall call) {
        String uri = call.getString("uri");
        double t = call.getDouble("t", 0.0);
        int size = call.getInt("size", 160);
        new Thread(() -> {
            try {
                JSObject res = new JSObject();
                res.put("url", VideoAnalyzer.thumb(getContext(), Uri.parse(uri), t, size));
                call.resolve(res);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : e.toString());
            }
        }).start();
    }

    private static final String CLIP_NAME = "[\\w.-]{1,150}\\.mp4";

    @PluginMethod
    public void clip(PluginCall call) {
        String uri = call.getString("uri"), name = call.getString("name");
        Double start = call.getDouble("start"), end = call.getDouble("end");
        if (uri == null || start == null || end == null || end <= start) { call.reject("Falta el vídeo o el tramo"); return; }
        if (name == null || !name.matches(CLIP_NAME)) { call.reject("Nombre no válido"); return; }
        Clipper.clip(getContext(), Uri.parse(uri), start, end, name,
            call.getInt("shortSide", 720), call.getInt("bitrate", 2_500_000),
            (file, existed, err) -> {
                if (err != null) { call.reject(err, "CLIP"); return; }
                call.resolve(describeClip(file).put("existed", existed));
            });
    }

    @PluginMethod
    public void clips(PluginCall call) {
        JSArray list = new JSArray();
        java.io.File[] files = Clipper.dir(getContext()).listFiles();
        if (files != null) for (java.io.File f : files) if (f.getName().matches(CLIP_NAME)) list.put(describeClip(f));
        JSObject res = new JSObject();
        res.put("clips", list);
        call.resolve(res);
    }

    @PluginMethod
    public void deleteClip(PluginCall call) {
        String name = call.getString("name");
        if (name == null || !name.matches(CLIP_NAME)) { call.reject("Nombre no válido"); return; }
        new java.io.File(Clipper.dir(getContext()), name).delete();
        call.resolve();
    }

    private static JSObject describeClip(java.io.File f) {
        JSObject o = new JSObject();
        o.put("name", f.getName());
        o.put("path", f.getAbsolutePath());
        o.put("bytes", f.length());
        return o;
    }

    // ---------- live ----------
    private LiveSession live = null;

    @PluginMethod
    public void startLive(PluginCall call) {
        if (getPermissionState("camera") != PermissionState.GRANTED) {
            requestPermissionForAlias("camera", call, "cameraAnswered");
            return;
        }
        if (Build.VERSION.SDK_INT < 29 && getPermissionState("storage") != PermissionState.GRANTED) {
            requestPermissionForAlias("storage", call, "cameraAnswered");
            return;
        }
        if (live != null) live.stop((r) -> {});
        boolean front = "front".equals(call.getString("lens", "back"));
        int bitrate = call.getInt("bitrate", 0);
        LiveSession s = new LiveSession(getActivity(), getBridge().getWebView(), front, bitrate, new LiveSession.Sink() {
            public void pose(JSObject f) { notifyListeners("pose", f); }
            public void status(JSObject st) { notifyListeners("status", st); }
        });
        live = s;
        Double z = call.getDouble("zoom");
        if (z != null) s.setZoom(z.floatValue());
        s.open((err) -> {
            if (err == null) call.resolve(s.zoomInfo());
            else { if (live == s) live = null; call.reject(err, "CAMERA"); }
        });
    }

    @PermissionCallback
    private void cameraAnswered(PluginCall call) {
        if (getPermissionState("camera") != PermissionState.GRANTED) { call.reject("Sin permiso para la cámara", "PERMISSION"); return; }
        startLive(call);
    }

    @PluginMethod
    public void pauseRecording(PluginCall call) { pauseOrResume(call, true); }

    @PluginMethod
    public void resumeRecording(PluginCall call) { pauseOrResume(call, false); }

    private void pauseOrResume(PluginCall call, boolean on) {
        LiveSession s = live;
        if (s == null || !s.pause(on)) { call.reject("No se está grabando"); return; }
        call.resolve();
    }

    @PluginMethod
    public void setZoom(PluginCall call) {
        LiveSession s = live;
        if (s == null) { call.reject("La cámara no está abierta"); return; }
        s.setZoom(call.getFloat("zoom", 1f));
        call.resolve(s.zoomInfo());
    }

    @PluginMethod
    public void record(PluginCall call) {
        LiveSession s = live;
        if (s == null) { call.reject("La cámara no está abierta"); return; }
        // a folder of the gallery: Movies/… or DCIM/… (the page checks it; this keeps it so)
        String folder = call.getString("folder", "Movies/Libreta");
        if (folder == null || !folder.matches("(Movies|DCIM)(/[^/]+)+")) folder = "Movies/Libreta";
        s.record(folder, (err) -> { if (err == null) call.resolve(); else call.reject(err, "RECORD"); });
    }

    @PluginMethod
    public void stopLive(PluginCall call) {
        LiveSession s = live;
        live = null;
        if (s == null) { call.resolve(new JSObject()); return; }
        s.stop(call::resolve);
    }

    @Override
    protected void handleOnPause() {
        // the camera goes away with the app: finish the video and tell the page
        LiveSession s = live;
        live = null;
        if (s != null) s.stop((res) -> notifyListeners("stopped", res, true));
    }

    @Override
    protected void handleOnDestroy() {
        VideoAnalyzer a = running;
        if (a != null) a.cancel();
        work.shutdown();
        if (live != null) { live.stop((r) -> {}); live = null; }
    }
}
