package app.elysium.figma.dev;

import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import java.io.File;
import java.security.KeyStore;
import java.util.ArrayList;
import javax.crypto.BadPaddingException;
import javax.crypto.SecretKey;
import app.elysium.figma.dev.OfflineCacheScope.Kind;

/** One database per installation; access is serialized with OfflineHome.clear(). */
final class OfflineCacheStore {
    private static final String ALIAS = "xijie.offline.cache.v1";
    private SQLiteDatabase database;
    private SecretKey secret;
    private String namespace;

    private static File file(Context context) {
        File root = context.getNoBackupFilesDir();
        if (root == null) throw new IllegalStateException();
        return new File(root, ALIAS + ".sqlite");
    }

    void erase(Context context) throws Exception {
        namespace = null;
        secret = null;
        if (database != null) {
            database.close();
            database = null;
        }
        File file = file(context);
        if (!file.exists()) return;
        // Independently discard the key even when the OS cannot unlink a file.
        try {
            KeyStore store = KeyStore.getInstance("AndroidKeyStore");
            store.load(null);
            if (store.containsAlias(ALIAS)) store.deleteEntry(ALIAS);
        } finally {
            SQLiteDatabase.deleteDatabase(file);
            if (file.exists()) throw new IllegalStateException();
        }
    }

    void adopt(Context context, String owner) {
        if (!owner.equals(namespace) && file(context).exists()) open(context, owner);
    }

    void open(Context context, String owner) {
        if (database == null) {
            SQLiteDatabase db = SQLiteDatabase.openOrCreateDatabase(file(context), null);
            try {
                db.execSQL("CREATE TABLE IF NOT EXISTS records (" +
                    "slot TEXT PRIMARY KEY NOT NULL, owner TEXT NOT NULL, kind TEXT NOT NULL," +
                    "written INTEGER NOT NULL, touched INTEGER NOT NULL, payload BLOB NOT NULL)");
                database = db;
            } finally {
                if (database == null) db.close();
            }
        }
        if (!owner.equals(namespace)) {
            database.delete("records", "owner<>?", new String[]{owner});
            namespace = owner;
        }
    }

    private SecretKey key() throws Exception {
        if (secret == null) secret = OfflineHomePlugin.key(ALIAS);
        return secret;
    }

    void remove(Kind kind, String slot) {
        database.delete("records", "owner=? AND kind=? AND slot=?", new String[]{namespace, kind.name, slot});
    }

    void clear(Kind kind) {
        if (kind == null) database.delete("records", null, null);
        else database.delete("records", "kind=?", new String[]{kind.name});
    }

    byte[] read(OfflineCacheScope scope, Kind kind, String slot, long now) throws Exception {
        // Even the largest image is a binary blob well below CursorWindow's 2 MiB limit.
        byte[] sealed;
        long written;
        try (Cursor cursor = database.rawQuery("SELECT written,payload FROM records WHERE owner=? AND kind=? AND slot=?",
                new String[]{namespace, kind.name, slot})) {
            if (!cursor.moveToFirst()) return null;
            written = cursor.getLong(0);
            sealed = cursor.getBlob(1);
        }
        if (kind.fresh(written, now)) {
            try {
                byte[] value = OfflineHomeScope.openBytes(key(), scope.aad(kind, slot, written), sealed, kind.maxBytes);
                database.execSQL("UPDATE records SET touched=? WHERE slot=?", new Object[]{now, slot});
                return value;
            } catch (BadPaddingException | IllegalArgumentException corrupt) {
                // A bad tag is a cache miss. Do not expose the plaintext or a crypto error.
            }
        }
        remove(kind, slot);
        scope.remove(kind, slot);
        return null;
    }

    interface Guard { void recheck() throws Exception; }

    void write(OfflineCacheScope scope, Kind kind, String slot, long now, byte[] bytes, Guard guard) throws Exception {
        byte[] sealed = OfflineHomeScope.seal(key(), scope.aad(kind, slot, now), bytes, kind.maxBytes);
        database.beginTransaction();
        try {
            database.execSQL("INSERT OR REPLACE INTO records(slot,owner,kind,written,touched,payload) VALUES(?,?,?,?,?,?)",
                new Object[]{slot, namespace, kind.name, now, now, sealed});
            // The scan is bounded by the previous quota plus one. Only metadata is fetched.
            ArrayList<String> expired = new ArrayList<>();
            int kept = 0;
            long total = 0;
            try (Cursor cursor = database.rawQuery("SELECT slot,written,length(payload) FROM records WHERE kind=? " +
                    "ORDER BY touched DESC,rowid DESC", new String[]{kind.name})) {
                while (cursor.moveToNext()) {
                    long size = cursor.getLong(2);
                    if (!kind.fresh(cursor.getLong(1), now) || kept >= kind.maxRows || total + size > kind.budget) {
                        expired.add(cursor.getString(0));
                    } else {
                        total += size;
                        kept++;
                    }
                }
            }
            for (String old : expired) {
                remove(kind, old);
                scope.remove(kind, old);
            }
            guard.recheck();
            database.setTransactionSuccessful();
        } finally {
            database.endTransaction();
        }
    }
}
