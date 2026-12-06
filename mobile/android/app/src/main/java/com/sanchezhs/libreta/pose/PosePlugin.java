package com.sanchezhs.libreta.pose;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CancellationException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Pose detection with MediaPipe, on the phone (JS: app/static/platform/pose.js).
 *   pickVideos()                    → { videos: [{ uri, name, lastModified, size }] }
 *   analyzeVideo({ uri, fps })      → { width, height, duration, delegate, frames: [{ t, pts }] }
 *                                     with "progress" events { fraction }; cancel() stops it
 *   thumb({ uri, t, size })         → { url } (a JPEG data URL)
 */
@CapacitorPlugin(name = "Pose")
public class PosePlugin extends Plugin {
    private final ExecutorService work = Executors.newSingleThreadExecutor();
    private volatile VideoAnalyzer running = null;

    @PluginMethod
    public void pickVideos(PluginCall call) {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType("video/*")
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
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
                if (m >= 0 && !c.isNull(m)) modified = c.getLong(m);
            }
        } catch (Exception ignored) {}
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

    @Override
    protected void handleOnDestroy() {
        VideoAnalyzer a = running;
        if (a != null) a.cancel();
        work.shutdown();
    }
}
