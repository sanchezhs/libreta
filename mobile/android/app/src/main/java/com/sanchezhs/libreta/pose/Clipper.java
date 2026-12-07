package com.sanchezhs.libreta.pose;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;

import androidx.media3.common.Effect;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.effect.Presentation;
import androidx.media3.transformer.Composition;
import androidx.media3.transformer.DefaultEncoderFactory;
import androidx.media3.transformer.EditedMediaItem;
import androidx.media3.transformer.EditedMediaItemSequence;
import androidx.media3.transformer.Effects;
import androidx.media3.transformer.ExportException;
import androidx.media3.transformer.ExportResult;
import androidx.media3.transformer.Transformer;
import androidx.media3.transformer.VideoEncoderSettings;

import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * A piece of a video as a clip of its own in the gallery: [start, end] seconds of the
 * source, scaled down to `shortSide` pixels on its short side (never up), re-encoded
 * in hardware (HEVC, H.264 where the phone has no HEVC encoder; HDR tone-mapped to
 * SDR) and saved as folder/name (e.g. "Movies/Libreta/Pino/Libre", "… .mp4").
 * The clip's second 0 is the source's `start`, so a pose track that starts there
 * lines up with it. A clip already saved under that name is left alone.
 */
final class Clipper {
    interface Done { void done(String uri, boolean existed, String error); }

    private static final ExecutorService io = Executors.newSingleThreadExecutor();

    static void clip(Context ctx, Uri src, double start, double end, String folder, String name,
                     int shortSide, int bitrate, long takenMs, Done cb) {
        io.execute(() -> {
            String existing = find(ctx.getContentResolver(), folder, name);
            if (existing != null) { cb.done(existing, true, null); return; }
            int[] size = videoSize(ctx, src);
            File tmp;
            try { tmp = File.createTempFile("clip", ".mp4", ctx.getCacheDir()); }
            catch (Exception e) { cb.done(null, false, e.toString()); return; }

            List<Effect> video = new ArrayList<>();
            if (size == null || Math.min(size[0], size[1]) > shortSide) video.add(Presentation.createForShortSide(shortSide));
            MediaItem item = new MediaItem.Builder().setUri(src)
                .setClippingConfiguration(new MediaItem.ClippingConfiguration.Builder()
                    .setStartPositionMs(Math.round(Math.max(0, start) * 1000))
                    .setEndPositionMs(Math.round(end * 1000)).build())
                .build();
            EditedMediaItem edited = new EditedMediaItem.Builder(item)
                .setEffects(new Effects(Collections.emptyList(), video)).build();
            Composition comp = new Composition.Builder(new EditedMediaItemSequence.Builder(edited).build())
                .setHdrMode(Build.VERSION.SDK_INT >= 29 ? Composition.HDR_MODE_TONE_MAP_HDR_TO_SDR_USING_OPEN_GL
                    : Composition.HDR_MODE_KEEP_HDR)
                .build();

            // Transformer runs on a thread with a Looper and calls back there.
            new Handler(Looper.getMainLooper()).post(() -> {
                Transformer t = new Transformer.Builder(ctx)
                    .setVideoMimeType(MimeTypes.VIDEO_H265)
                    .setEncoderFactory(new DefaultEncoderFactory.Builder(ctx)
                        .setRequestedVideoEncoderSettings(new VideoEncoderSettings.Builder().setBitrate(bitrate).build())
                        .setEnableFallback(true).build())
                    .addListener(new Transformer.Listener() {
                        @Override public void onCompleted(Composition c, ExportResult r) {
                            io.execute(() -> {
                                try { cb.done(save(ctx.getContentResolver(), tmp, folder, name, takenMs), false, null); }
                                catch (Exception e) { cb.done(null, false, e.toString()); }
                                finally { tmp.delete(); }
                            });
                        }
                        @Override public void onError(Composition c, ExportResult r, ExportException e) {
                            tmp.delete();
                            cb.done(null, false, e.getMessage() != null ? e.getMessage() : e.toString());
                        }
                    })
                    .build();
                t.start(comp, tmp.getAbsolutePath());
            });
        });
    }

    /** [width, height] of the video as shown (rotation applied), or null. */
    private static int[] videoSize(Context ctx, Uri src) {
        MediaMetadataRetriever r = new MediaMetadataRetriever();
        try {
            r.setDataSource(ctx, src);
            int w = Integer.parseInt(r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH));
            int h = Integer.parseInt(r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT));
            String rot = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION);
            return "90".equals(rot) || "270".equals(rot) ? new int[] { h, w } : new int[] { w, h };
        } catch (Exception e) {
            return null;
        } finally {
            try { r.release(); } catch (Exception ignored) {}
        }
    }

    /** The clip saved before under folder/name (by this app), or null. */
    private static String find(ContentResolver cr, String folder, String name) {
        Uri coll = MediaStore.Video.Media.EXTERNAL_CONTENT_URI;
        String sel; String[] args;
        if (Build.VERSION.SDK_INT >= 29) {
            sel = MediaStore.Video.Media.RELATIVE_PATH + "=? AND " + MediaStore.Video.Media.DISPLAY_NAME + "=?";
            args = new String[] { folder + "/", name };
        } else {
            sel = MediaStore.Video.Media.DATA + "=?";
            args = new String[] { new File(legacyDir(folder), name).getAbsolutePath() };
        }
        try (Cursor c = cr.query(coll, new String[] { MediaStore.Video.Media._ID }, sel, args, null)) {
            if (c != null && c.moveToFirst()) return Uri.withAppendedPath(coll, String.valueOf(c.getLong(0))).toString();
        } catch (Exception ignored) {}
        return null;
    }

    private static File legacyDir(String folder) {
        return new File(Environment.getExternalStorageDirectory(), folder);
    }

    /** Copy the finished file into the gallery; returns its content:// uri. */
    private static String save(ContentResolver cr, File tmp, String folder, String name, long takenMs) throws Exception {
        ContentValues cv = new ContentValues();
        cv.put(MediaStore.Video.Media.DISPLAY_NAME, name);
        cv.put(MediaStore.Video.Media.MIME_TYPE, "video/mp4");
        if (takenMs > 0) cv.put(MediaStore.Video.Media.DATE_TAKEN, takenMs);
        if (Build.VERSION.SDK_INT >= 29) {
            cv.put(MediaStore.Video.Media.RELATIVE_PATH, folder);
            cv.put(MediaStore.Video.Media.IS_PENDING, 1);
        } else {
            File dir = legacyDir(folder);
            if (!dir.isDirectory() && !dir.mkdirs()) throw new Exception("No se pudo crear " + folder);
            cv.put(MediaStore.Video.Media.DATA, new File(dir, name).getAbsolutePath());
        }
        Uri uri = cr.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, cv);
        if (uri == null) throw new Exception("La galería no aceptó el vídeo");
        try (InputStream in = new FileInputStream(tmp); OutputStream out = cr.openOutputStream(uri)) {
            if (out == null) throw new Exception("No se pudo escribir el vídeo");
            byte[] buf = new byte[1 << 16];
            for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
        } catch (Exception e) {
            cr.delete(uri, null, null);
            throw e;
        }
        if (Build.VERSION.SDK_INT >= 29) {
            ContentValues done = new ContentValues();
            done.put(MediaStore.Video.Media.IS_PENDING, 0);
            cr.update(uri, done, null, null);
        }
        return uri.toString();
    }

    private Clipper() {}
}
