package com.sanchezhs.libreta.pose;

import android.content.Context;
import android.util.Log;

import com.google.mediapipe.tasks.components.containers.NormalizedLandmark;
import com.google.mediapipe.tasks.core.BaseOptions;
import com.google.mediapipe.tasks.core.Delegate;
import com.google.mediapipe.tasks.vision.core.RunningMode;
import com.google.mediapipe.tasks.vision.poselandmarker.PoseLandmarker;
import com.google.mediapipe.tasks.vision.poselandmarker.PoseLandmarkerResult;

import org.json.JSONArray;

import java.util.List;
import java.util.function.Consumer;

/**
 * Creates MediaPipe pose landmarkers with the settings of the browser version
 * (app/static/features/skills/analysis/video.js): the "full" model, one pose,
 * confidences 0.5, GPU with a CPU fallback.
 */
final class PoseEngine {
    private static final String TAG = "LibretaPose";
    static final String MODEL = "models/pose_landmarker_full.task";
    private static Boolean gpuWorks = null;   // learnt on the first try, for this run of the app

    private PoseEngine() {}

    /** extra: more options (e.g. the result listener of LIVE_STREAM), or null. */
    static PoseLandmarker create(Context ctx, RunningMode mode,
                                 Consumer<PoseLandmarker.PoseLandmarkerOptions.Builder> extra) {
        if (gpuWorks == null || gpuWorks) {
            try {
                PoseLandmarker lm = build(ctx, mode, Delegate.GPU, extra);
                gpuWorks = true;
                return lm;
            } catch (RuntimeException e) {
                Log.w(TAG, "GPU delegate failed, using the CPU", e);
                gpuWorks = false;
            }
        }
        return build(ctx, mode, Delegate.CPU, extra);
    }

    static String delegate() { return Boolean.TRUE.equals(gpuWorks) ? "GPU" : "CPU"; }

    private static PoseLandmarker build(Context ctx, RunningMode mode, Delegate delegate,
                                        Consumer<PoseLandmarker.PoseLandmarkerOptions.Builder> extra) {
        PoseLandmarker.PoseLandmarkerOptions.Builder b = PoseLandmarker.PoseLandmarkerOptions.builder()
            .setBaseOptions(BaseOptions.builder().setModelAssetPath(MODEL).setDelegate(delegate).build())
            .setRunningMode(mode)
            .setNumPoses(1)
            .setMinPoseDetectionConfidence(0.5f)
            .setMinPosePresenceConfidence(0.5f)
            .setMinTrackingConfidence(0.5f);
        if (extra != null) extra.accept(b);
        return PoseLandmarker.createFromOptions(ctx, b.build());
    }

    /** The first pose as [[x, y, visibility] × 33], rounded to 4 decimals; null if none. */
    static JSONArray points(PoseLandmarkerResult r) {
        if (r == null || r.landmarks().isEmpty()) return null;
        List<NormalizedLandmark> pose = r.landmarks().get(0);
        JSONArray pts = new JSONArray();
        try {
            for (NormalizedLandmark p : pose) {
                JSONArray q = new JSONArray();
                q.put(round4(p.x()));
                q.put(round4(p.y()));
                q.put(round4(p.visibility().orElse(0f)));
                pts.put(q);
            }
        } catch (org.json.JSONException e) { return null; }
        return pts;
    }

    static double round4(float v) { return Math.round(v * 1e4) / 1e4; }
}
