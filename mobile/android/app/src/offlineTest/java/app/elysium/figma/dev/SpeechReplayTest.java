package app.elysium.figma.dev;

import com.k2fsa.sherpa.onnx.GeneratedAudio;
import java.util.Arrays;

/** Standalone JVM test. Use sherpa-onnx classes.jar and kotlin-stdlib, no Android runtime or model. */
public final class SpeechReplayTest {
    private static void check(boolean ok, String fail) {
        if (!ok) throw new AssertionError(fail);
    }

    private static byte[] key(String... args) {
        return SpeechReplay.key(args[0], args[1], args[2], args[3], args[4], args[5]);
    }

    public static void main(String[] args) {
        String[] request = {"[\"alice\",\"f5ec2dbf-c1b6-42f8-bd64-78322153a527\"]", null,
                "最近怎么样？", "zh-CN", "female", "warm"};
        byte[] digest = key(request);
        check(digest != null && Arrays.equals(digest, key(request)), "identical request");
        check(key(null, null, request[2], request[3], request[4], request[5]) == null, "no account");
        check(key(null, " ", request[2], request[3], request[4], request[5]) == null, "blank scope");
        check(key(null, "alice", request[2], request[3], request[4], request[5]) != null, "explicit scope");
        check(key(null, null, "你回来啦。今天过得怎么样？坐一会儿，慢慢跟我说。", "zh-CN", "male", "deep") != null,
                "public preview");
        check(!Arrays.equals(key(null, "alice", "xyz", "zh-CN", "male", "warm"),
                key(null, "alicex", "yz", "zh-CN", "male", "warm")), "field boundaries");

        SpeechReplay take = new SpeechReplay(digest);
        GeneratedAudio a = new GeneratedAudio(new float[12000], 24000);
        GeneratedAudio b = new GeneratedAudio(new float[24000], 24000);
        check(take.append(a) && take.append(b), "record chunks");
        check(take.lookup(digest, 100) == null, "unfinished playback");
        check(take.complete(101) && !take.append(a), "freeze after completion");
        check(take.lookup(digest, 102).equals(Arrays.asList(a, b)), "reuse both buffers in order");
        check(take.lookup(null, 102) == null, "clone and unscoped requests");
        String[] changed = {request[0].replace("alice", "bob"), "new-role", " 最近怎么样？", "zh_CN", "male", "deep"};
        for (int i = 0; i < request.length; i++) {
            String[] other = request.clone();
            other[i] = changed[i];
            check(take.lookup(key(other), 103) == null, "mismatched field " + i);
        }
        check(take.lookup(digest, 100 + SpeechReplay.TTL_MS) != null, "just before expiration");
        check(!take.complete(120), "replay must not extend lifetime");
        check(take.lookup(digest, 101 + SpeechReplay.TTL_MS) == null, "hard expiration");
        SpeechReplay longTake = new SpeechReplay(digest);
        check(longTake.append(new GeneratedAudio(new float[SpeechReplay.MAX_SAMPLES], 24000)), "at capacity");
        check(!longTake.append(a) && !longTake.append(b), "drop oversize utterance");
        check(!longTake.complete(104) && longTake.lookup(digest, 105) == null, "never replay truncated text");
        System.out.println("SpeechReplayTest passed");
    }
}
