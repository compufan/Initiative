package org.initiative.klingel

import android.app.BroadcastOptions
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log
import org.json.JSONObject
import kotlin.concurrent.thread

/** Ein Abo bestellen oder abbestellen; die Antwort kommt beim [PushEmpfaenger] an. */
object Push {
    fun bestellen(c: Context, k: Kopplung) = senden(c, k, "REGISTER")
    fun abbestellen(c: Context, k: Kopplung) = senden(c, k, "UNREGISTER")

    private fun senden(c: Context, k: Kopplung, was: String) {
        val absicht = Intent("org.unifiedpush.android.distributor.$was")
            .setPackage(c.packageName)
            .putExtra("token", k.marke)
            .putExtra("vapid", k.vapid)
            // Weist diese App als Absender aus (vor Android 14).
            .putExtra("pi", PendingIntent.getBroadcast(c, 0, Intent().setPackage(c.packageName), PendingIntent.FLAG_IMMUTABLE))
        if (Build.VERSION.SDK_INT >= 34) {
            c.sendBroadcast(absicht, null, BroadcastOptions.makeBasic().setShareIdentityEnabled(true).toBundle())
        } else {
            c.sendBroadcast(absicht)
        }
    }
}

class PushEmpfaenger : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val c = context.applicationContext
        val k = Ablage.mit(c, intent.getStringExtra("token") ?: return) ?: return
        val fertig = goAsync()
        thread {
            try {
                when (intent.action?.substringAfterLast('.')) {
                    "NEW_ENDPOINT" -> intent.getStringExtra("endpoint")?.let { neueAdresse(c, k, it) }
                    "MESSAGE" -> intent.getByteArrayExtra("bytesMessage")?.let { nachricht(c, k, it) }
                    "REGISTRATION_FAILED" -> {
                        k.fehler = c.getString(R.string.push_fehlt)
                        Ablage.sichern(c, k)
                    }
                }
            } catch (e: Exception) {
                Log.w("Klingel", "Mitteilung nicht verarbeitet", e)
            } finally {
                fertig.finish()
            }
        }
    }

    private fun neueAdresse(c: Context, k: Kopplung, adresse: String) {
        if (k.code == null && k.adresse == adresse) return
        try {
            if (k.code != null) k.koppeln(adresse) else k.adresseMelden(adresse)
        } catch (e: Exception) {
            k.fehler = e.message ?: c.getString(R.string.kein_netz)
        }
        Ablage.sichern(c, k)
    }

    private fun nachricht(c: Context, k: Kopplung, roh: ByteArray) {
        val p = JSONObject(Krypto.oeffnen(k.schluessel, roh).decodeToString())
        val art = p.optString("kind")
        if (art == "klingel-probe") {
            Klingeln.an(c, Anruf(k.marke, Klingeln.PROBE, c.getString(R.string.probeanruf), k.titel, "/", null))
            return
        }
        if (!art.startsWith("anruf") && !art.startsWith("gruppenanruf")) return
        val nachweis = p.optJSONObject("klingeln")
        if (nachweis == null) {
            // Angenommen, abgelehnt, verpasst: aus.
            Klingeln.aus(c, p.optString("tag").substringAfter(':'))
            return
        }
        val id = nachweis.getString("anruf")
        // Der Server wiederholt alle zehn Sekunden; hier klingelt es schon – oder absichtlich nicht mehr.
        if (Klingeln.bekannt(c, id)) return
        // Dann auch nichts bestätigen: Nach zehn Sekunden übernimmt die Web-App.
        if (!Klingeln.moeglich(c)) return
        if (!k.klingeltNoch(nachweis)) return
        Klingeln.an(c, Anruf(k.marke, id, p.optString("title"), p.optString("body"), p.optString("url", "/"), nachweis))
    }
}
