package app.buddy.assistant;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Eddie's settings on the phone. The server token is encrypted with a key that never leaves the Android Keystore. */
final class EddiePrefs {
    private static final String KEY = "eddie-token";

    private EddiePrefs() {
    }

    static SharedPreferences sp(Context c) {
        return c.getSharedPreferences("eddie", Context.MODE_PRIVATE);
    }

    static String url(Context c) {
        return sp(c).getString("url", "");
    }

    static boolean paired(Context c) {
        return !url(c).isEmpty() && !token(c).isEmpty();
    }

    static void save(Context c, String url, String token) {
        sp(c).edit().putString("url", url).putString("token", token.isEmpty() ? "" : encrypt(token)).apply();
    }

    static String token(Context c) {
        String stored = sp(c).getString("token", "");
        if (stored.isEmpty()) return "";
        try {
            byte[] all = Base64.decode(stored, Base64.NO_WRAP);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, all, 0, 12));
            return new String(cipher.doFinal(all, 12, all.length - 12), StandardCharsets.UTF_8);
        } catch (Exception e) {
            return ""; // the key is gone (restored to another phone): pair again
        }
    }

    private static String encrypt(String text) {
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key());
            byte[] iv = cipher.getIV();
            byte[] data = cipher.doFinal(text.getBytes(StandardCharsets.UTF_8));
            byte[] all = new byte[iv.length + data.length];
            System.arraycopy(iv, 0, all, 0, iv.length);
            System.arraycopy(data, 0, all, iv.length, data.length);
            return Base64.encodeToString(all, Base64.NO_WRAP);
        } catch (Exception e) {
            throw new IllegalStateException("Das Token lässt sich nicht verschlüsseln", e);
        }
    }

    private static SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (!store.containsAlias(KEY)) {
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .build());
            generator.generateKey();
        }
        return (SecretKey) store.getKey(KEY, null);
    }

    /** Eddie's look as the server has it; the app's accent colour follows the figure. */
    static void saveAvatar(Context c, org.json.JSONObject avatar) {
        SharedPreferences.Editor edit = sp(c).edit()
                .putString("avatar_shape", avatar.optString("shape", EddieShapes.DEFAULT_SHAPE))
                .putString("avatar_eyes", avatar.optString("eyes", EddieShapes.DEFAULT_EYES));
        String color = avatar.optString("color");
        if (color.matches("#[0-9a-fA-F]{6}")) {
            int value = android.graphics.Color.parseColor(color);
            edit.putInt("avatar_color", value);
            Prefs.setAccent(c, value);
        }
        edit.apply();
    }

    static String avatarShape(Context c) {
        return sp(c).getString("avatar_shape", EddieShapes.DEFAULT_SHAPE);
    }

    static String avatarEyes(Context c) {
        return sp(c).getString("avatar_eyes", EddieShapes.DEFAULT_EYES);
    }

    static int avatarColor(Context c) {
        return sp(c).getInt("avatar_color", EddieShapes.DEFAULT_COLOR);
    }

    static boolean flag(Context c, String name, boolean fallback) {
        return sp(c).getBoolean(name, fallback);
    }

    static void setFlag(Context c, String name, boolean on) {
        sp(c).edit().putBoolean(name, on).apply();
    }
}
