package app.buddy.assistant;

import android.content.Context;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.ImageDecoder;
import android.media.AudioFormat;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayList;
import java.util.List;

/** What attachments need on the phone: names, smaller pictures, frames of a video, and what is said in a recording. */
final class EddieMedia {
    private static final int RATE = 16000;
    /** Longer recordings are attached without their words. */
    private static final int MOST_SECONDS = 20 * 60, PART_SECONDS = 60;

    private EddieMedia() {
    }

    static String kind(Context c, Uri uri) {
        String type = c.getContentResolver().getType(uri);
        if (type == null) type = "";
        return type.startsWith("image/") ? "image" : type.startsWith("audio/") ? "audio" : type.startsWith("video/") ? "video" : "file";
    }

    static String name(Context c, Uri uri) {
        try (Cursor cursor = c.getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && cursor.getString(0) != null) return cursor.getString(0);
        } catch (RuntimeException ignored) { // no name to be had
        }
        String last = uri.getLastPathSegment();
        return last == null ? "datei" : last;
    }

    /** A picture no larger than {@code most} on its long side. */
    static Bitmap picture(Context c, Uri uri, int most) throws IOException {
        return ImageDecoder.decodeBitmap(ImageDecoder.createSource(c.getContentResolver(), uri), (decoder, info, source) -> {
            int width = info.getSize().getWidth(), height = info.getSize().getHeight();
            float scale = Math.min(1f, (float) most / Math.max(width, height));
            decoder.setTargetSize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
            decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
        });
    }

    static String jpeg(Bitmap picture) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        picture.compress(Bitmap.CompressFormat.JPEG, 82, out);
        return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
    }

    /** Four pictures across a video, so Eddie sees what happens in it. */
    static List<String> frames(Context c, Uri uri) {
        List<String> out = new ArrayList<>();
        try (MediaMetadataRetriever video = new MediaMetadataRetriever()) {
            video.setDataSource(c, uri);
            String length = video.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
            long ms = length == null ? 0 : Long.parseLong(length);
            for (double share : new double[]{0.05, 0.35, 0.65, 0.95}) {
                Bitmap frame = video.getScaledFrameAtTime((long) (ms * share) * 1000, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, 1280, 1280);
                if (frame != null) out.add(jpeg(frame));
                if (ms == 0) break;
            }
        } catch (IOException | RuntimeException e) {
            Log.w("eddie", "Video: " + e.getMessage());
        }
        return out;
    }

    /** What is said in the recording, written down by Voiceo on this phone; null without it or without sound. */
    static String transcribe(Context c, Uri uri) {
        if (!EddieVoice.voiceoWrites(c)) return null;
        File file = new File(c.getCacheDir(), "attachment.wav");
        try {
            byte[] pcm = speech(c, uri);
            if (pcm == null) return null;
            StringBuilder text = new StringBuilder();
            int part = PART_SECONDS * RATE * 2;
            for (int at = 0; at < pcm.length; at += part) {
                try (OutputStream out = new FileOutputStream(file)) {
                    wav(out, pcm, at, Math.min(part, pcm.length - at));
                }
                try (ParcelFileDescriptor audio = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)) {
                    Bundle extras = new Bundle();
                    extras.putParcelable("audio", audio);
                    Bundle answer = c.getContentResolver().call(EddieVoice.VOICEO, "transcribe", null, extras);
                    if (answer == null || !answer.getBoolean("ok")) return null;
                    String words = answer.getString("text", "").trim();
                    if (!words.isEmpty()) text.append(text.length() > 0 ? " " : "").append(words);
                }
            }
            return text.length() == 0 ? null : text.toString();
        } catch (IOException | RuntimeException e) {
            Log.w("eddie", "Abschrift: " + e.getMessage());
            return null;
        } finally {
            file.delete();
        }
    }

    /** The sound track as 16 kHz mono, 16 bit; null if there is none or it is too long. */
    private static byte[] speech(Context c, Uri uri) throws IOException {
        MediaExtractor extractor = new MediaExtractor();
        MediaCodec codec = null;
        try {
            extractor.setDataSource(c, uri, null);
            MediaFormat format = null;
            for (int i = 0; i < extractor.getTrackCount(); i++) {
                String mime = extractor.getTrackFormat(i).getString(MediaFormat.KEY_MIME);
                if (mime != null && mime.startsWith("audio/")) {
                    extractor.selectTrack(i);
                    format = extractor.getTrackFormat(i);
                    break;
                }
            }
            if (format == null) return null;
            codec = MediaCodec.createDecoderByType(format.getString(MediaFormat.KEY_MIME));
            codec.configure(format, null, null, 0);
            codec.start();
            Resampler out = new Resampler(format.getInteger(MediaFormat.KEY_SAMPLE_RATE), format.getInteger(MediaFormat.KEY_CHANNEL_COUNT));
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            boolean fed = false;
            for (int idle = 0; idle < 500; ) {
                if (!fed) {
                    int in = codec.dequeueInputBuffer(10_000);
                    if (in >= 0) {
                        int size = extractor.readSampleData(codec.getInputBuffer(in), 0);
                        fed = size < 0;
                        codec.queueInputBuffer(in, 0, Math.max(0, size), fed ? 0 : extractor.getSampleTime(),
                                fed ? MediaCodec.BUFFER_FLAG_END_OF_STREAM : 0);
                        if (!fed) extractor.advance();
                    }
                }
                int index = codec.dequeueOutputBuffer(info, 10_000);
                if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    MediaFormat now = codec.getOutputFormat();
                    out.format(now.getInteger(MediaFormat.KEY_SAMPLE_RATE), now.getInteger(MediaFormat.KEY_CHANNEL_COUNT),
                            now.containsKey(MediaFormat.KEY_PCM_ENCODING) && now.getInteger(MediaFormat.KEY_PCM_ENCODING) == AudioFormat.ENCODING_PCM_FLOAT);
                } else if (index >= 0) {
                    idle = 0;
                    ByteBuffer data = codec.getOutputBuffer(index);
                    data.position(info.offset).limit(info.offset + info.size);
                    out.add(data.order(ByteOrder.nativeOrder()));
                    codec.releaseOutputBuffer(index, false);
                    if (out.size() > MOST_SECONDS * RATE * 2) return null;
                    if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) break;
                } else {
                    idle++;
                }
            }
            return out.bytes();
        } finally {
            if (codec != null) codec.release();
            extractor.release();
        }
    }

    /** Mixes down to one channel and averages down to 16 kHz. */
    private static final class Resampler {
        private final ByteArrayOutputStream out = new ByteArrayOutputStream();
        private int rate, channels;
        private boolean floats;
        private long phase;
        private float sum;
        private int count;

        Resampler(int rate, int channels) {
            format(rate, channels, false);
        }

        void format(int rate, int channels, boolean floats) {
            this.rate = Math.max(1, rate);
            this.channels = Math.max(1, channels);
            this.floats = floats;
        }

        void add(ByteBuffer data) {
            int width = floats ? 4 : 2;
            while (data.remaining() >= width * channels) {
                float sample = 0;
                for (int i = 0; i < channels; i++) sample += floats ? data.getFloat() : data.getShort() / 32768f;
                sum += sample / channels;
                count++;
                phase += RATE;
                if (phase < rate) continue;
                float mean = sum / count;
                int value = Math.round(Math.max(-1, Math.min(1, mean)) * 32767);
                for (; phase >= rate; phase -= rate) {
                    out.write(value & 0xFF);
                    out.write((value >> 8) & 0xFF);
                }
                sum = 0;
                count = 0;
            }
        }

        int size() {
            return out.size();
        }

        byte[] bytes() {
            return out.toByteArray();
        }
    }

    private static void wav(OutputStream out, byte[] pcm, int from, int length) throws IOException {
        ByteBuffer head = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN);
        head.put("RIFF".getBytes("US-ASCII")).putInt(36 + length).put("WAVEfmt ".getBytes("US-ASCII"))
                .putInt(16).putShort((short) 1).putShort((short) 1).putInt(RATE).putInt(RATE * 2)
                .putShort((short) 2).putShort((short) 16).put("data".getBytes("US-ASCII")).putInt(length);
        out.write(head.array());
        out.write(pcm, from, length);
    }
}
