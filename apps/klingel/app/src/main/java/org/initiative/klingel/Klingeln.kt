package org.initiative.klingel

import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Person
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.drawable.Icon
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import org.json.JSONObject
import kotlin.concurrent.thread

class Anruf(
    val marke: String,
    val id: String,
    val titel: String,
    val text: String,
    val weg: String,
    val nachweis: JSONObject?,
) {
    fun in_(i: Intent): Intent = i.putExtra("marke", marke).putExtra("id", id).putExtra("titel", titel)
        .putExtra("text", text).putExtra("weg", weg).putExtra("nachweis", nachweis?.toString())

    companion object {
        fun aus(i: Intent): Anruf? {
            return Anruf(
                i.getStringExtra("marke") ?: return null, i.getStringExtra("id") ?: return null,
                i.getStringExtra("titel") ?: "", i.getStringExtra("text") ?: "",
                i.getStringExtra("weg") ?: "/", i.getStringExtra("nachweis")?.let(::JSONObject),
            )
        }
    }
}

/**
 * Das Klingeln selbst ist eine Mitteilung im Kanal „Anrufe“: Ton,
 * Klingellautstärke, Vibration und „Nicht stören“ regelt damit Android.
 */
object Klingeln {
    const val PROBE = "probe"
    const val KANAL = "anrufe"
    private const val NUMMER = 1

    /** Länger klingelt kein Anruf; danach hört es auch ohne Nachricht vom Server auf. */
    const val HOECHSTENS_MS = 50_000L

    fun kanal(c: Context) {
        val kanal = NotificationChannel(KANAL, c.getString(R.string.kanal), NotificationManager.IMPORTANCE_HIGH)
        kanal.setSound(
            RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
            AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build(),
        )
        kanal.enableVibration(true)
        kanal.vibrationPattern = longArrayOf(0, 1000, 1000)
        kanal.lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        dienst(c).createNotificationChannel(kanal)
    }

    /** Hat jemand Mitteilungen oder den Kanal abgeschaltet, klingelt hier nichts. */
    fun moeglich(c: Context): Boolean = dienst(c).areNotificationsEnabled() &&
        dienst(c).getNotificationChannel(KANAL)?.importance != NotificationManager.IMPORTANCE_NONE

    fun dienst(c: Context): NotificationManager = c.getSystemService(NotificationManager::class.java)

    private fun merker(c: Context) = c.getSharedPreferences("zuletzt", Context.MODE_PRIVATE)

    /** Klingelte dieser Anruf hier schon? Ein neuer Prozess fragt die Ablage. */
    fun bekannt(c: Context, id: String) = merker(c).getString("anruf", null) == id

    fun an(c: Context, a: Anruf) {
        kanal(c)
        if (a.id != PROBE) merker(c).edit().putString("anruf", a.id).commit()
        val nichtAendern = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        fun seite(was: String, nr: Int) = PendingIntent.getActivity(
            c, nr, a.in_(Intent(c, KlingelActivity::class.java).setAction(was)), nichtAendern,
        )
        val zeigen = seite("zeigen", 1)
        val annehmen = seite("annehmen", 2)
        val ablehnen = PendingIntent.getBroadcast(c, 3, a.in_(Intent(c, AblehnenEmpfaenger::class.java)), nichtAendern)
        val b = Notification.Builder(c, KANAL)
            .setSmallIcon(R.drawable.hoerer)
            .setContentTitle(a.titel)
            .setContentText(a.text)
            .setCategory(Notification.CATEGORY_CALL)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setTimeoutAfter(HOECHSTENS_MS)
            .setContentIntent(zeigen)
            .setFullScreenIntent(zeigen, true)
        if (Build.VERSION.SDK_INT >= 31) {
            b.style = Notification.CallStyle.forIncomingCall(
                Person.Builder().setName(a.titel.ifBlank { c.getString(R.string.app) }).setImportant(true).build(), ablehnen, annehmen,
            )
        } else {
            val bild = Icon.createWithResource(c, R.drawable.hoerer)
            b.addAction(Notification.Action.Builder(bild, c.getString(R.string.ablehnen), ablehnen).build())
            b.addAction(Notification.Action.Builder(bild, c.getString(R.string.annehmen), annehmen).build())
        }
        // Immer wieder, bis jemand reagiert.
        dienst(c).notify(a.id, NUMMER, b.build().apply { flags = flags or Notification.FLAG_INSISTENT })
    }

    fun aus(c: Context, id: String) {
        // Auch merken: Eine verspätete Wiederholung klingelt nicht mehr.
        if (id != PROBE) merker(c).edit().putString("anruf", id).commit()
        dienst(c).cancel(id, NUMMER)
        KlingelActivity.schliessen(id)
    }

    fun ablehnen(c: Context, a: Anruf, danach: () -> Unit = {}) {
        aus(c, a.id)
        val k = Ablage.mit(c, a.marke)
        thread {
            try {
                if (a.nachweis != null) k?.ablehnen(a.nachweis)
            } catch (_: Exception) {
                // Ohne Netz: Beim Anrufer klingelt es dann eben aus.
            } finally {
                danach()
            }
        }
    }

    /** Die Web-App beim Anruf öffnen – am liebsten die installierte. */
    fun oeffnen(c: Context, a: Anruf) {
        aus(c, a.id)
        val k = Ablage.mit(c, a.marke) ?: return
        // Der Server nennt den Weg ohne Instanz; deren App liegt unter `/i/<slug>`.
        var ziel = k.server + (if (k.instanz.isEmpty() || a.weg.startsWith("/i/")) "" else "/i/${k.instanz}") +
            "/" + a.weg.removePrefix(k.server).trimStart('/')
        if (a.nachweis != null) {
            ziel += (if ('?' in ziel) "&" else "?") + "annehmen=" + a.id + "." + a.nachweis.getString("nachweis")
        }
        val absicht = Intent(Intent.ACTION_VIEW, Uri.parse(ziel)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        // Mehrere Instanzen sind mehrere Apps: Die mit dem längsten passenden Pfad ist gemeint.
        c.packageManager.queryIntentActivities(absicht, PackageManager.GET_RESOLVED_FILTER or PackageManager.MATCH_ALL)
            .filter { it.activityInfo.packageName.startsWith("org.chromium.webapk") }
            .maxByOrNull { r ->
                val f = r.filter ?: return@maxByOrNull 0
                (0 until f.countDataPaths()).maxOfOrNull { f.getDataPath(it).path.length } ?: 0
            }
            ?.let { absicht.setPackage(it.activityInfo.packageName) }
        try {
            c.startActivity(absicht)
        } catch (_: Exception) {
            c.startActivity(absicht.setPackage(null))
        }
    }

    fun gesperrt(c: Context) = c.getSystemService(KeyguardManager::class.java).isKeyguardLocked
}

class AblehnenEmpfaenger : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val a = Anruf.aus(intent) ?: return
        val fertig = goAsync()
        Klingeln.ablehnen(context.applicationContext, a) { fertig.finish() }
    }
}
