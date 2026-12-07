package com.sanchezhs.libreta.pose;

import android.content.Context;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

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
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * A piece of a video as a clip of the app's own: [start, end] seconds of the source,
 * scaled down to `shortSide` pixels on its short side (never up), re-encoded in
 * hardware (HEVC, H.264 where the phone has no HEVC encoder; HDR tone-mapped to SDR),
 * without audio, saved in the app's private folder clips/ as `name`. The gallery is
 * only read, never written. The clip's second 0 is the source's `start`, so a pose
 * track that starts there lines up with it. A clip already there is left alone.
 * The server keeps them for good (and compresses them again); the page uploads each
 * and then deletes it here.
 */
final class Clipper {
    interface Done { void done(File file, boolean existed, String error); }

    private static final ExecutorService io = Executors.newSingleThreadExecutor();

    static File dir(Context ctx) {
        File d = new File(ctx.getFilesDir(), "clips");
        if (!d.isDirectory()) d.mkdirs();
        return d;
    }

    static void clip(Context ctx, Uri src, double start, double end, String name, int shortSide, int bitrate, Done cb) {
        io.execute(() -> {
            File out = new File(dir(ctx), name);
            if (out.isFile() && out.length() > 0) { cb.done(out, true, null); return; }
            int[] size = videoSize(ctx, src);
            File tmp = new File(dir(ctx), name + ".part");

            List<Effect> video = new ArrayList<>();
            if (size == null || Math.min(size[0], size[1]) > shortSide) video.add(Presentation.createForShortSide(shortSide));
            MediaItem item = new MediaItem.Builder().setUri(src)
                .setClippingConfiguration(new MediaItem.ClippingConfiguration.Builder()
                    .setStartPositionMs(Math.round(Math.max(0, start) * 1000))
                    .setEndPositionMs(Math.round(end * 1000)).build())
                .build();
            EditedMediaItem edited = new EditedMediaItem.Builder(item).setRemoveAudio(true)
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
                            if (tmp.renameTo(out)) cb.done(out, false, null);
                            else { tmp.delete(); cb.done(null, false, "No se pudo guardar el clip"); }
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

    private Clipper() {}
}
