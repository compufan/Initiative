package org.initiative.klingel

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.WindowInsets
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import java.lang.ref.WeakReference
import java.util.UUID
import kotlin.concurrent.thread

/** Kopplungen, Erlaubnisse und Probe. Mehr hat die App nicht zu zeigen. */
class HauptActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        offen = WeakReference(this)
        Klingeln.kanal(this)
        if (savedInstanceState == null) koppelnFragen(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        koppelnFragen(intent)
    }

    override fun onResume() {
        super.onResume()
        zeichnen()
    }

    /** `initiativeklingel://koppeln?server=…&instanz=…&code=…&vapid=…&titel=…` */
    private fun koppelnFragen(i: Intent) {
        val u = i.data ?: return
        i.data = null
        val server = Uri.parse(u.getQueryParameter("server") ?: return)
        val code = u.getQueryParameter("code") ?: return
        val vapid = u.getQueryParameter("vapid") ?: return
        val wirt = server.host
        // Nur https: Sonst läse unterwegs jemand mit, wer wen anruft.
        if (server.scheme != "https" || wirt.isNullOrEmpty() || server.userInfo != null) return
        val adresse = "https://" + wirt + (if (server.port > 0) ":${server.port}" else "")
        val instanz = u.getQueryParameter("instanz").orEmpty()
        val titel = u.getQueryParameter("titel").orEmpty().ifBlank { wirt }.take(60)
        AlertDialog.Builder(this)
            .setTitle(getString(R.string.koppeln_titel, titel))
            .setMessage(getString(R.string.koppeln_text, wirt))
            .setNegativeButton(R.string.abbrechen, null)
            .setPositiveButton(R.string.koppeln) { _, _ ->
                Ablage.alle(this).filter { it.server == adresse && it.instanz == instanz }.forEach { entfernen(it) }
                val k = Kopplung(UUID.randomUUID().toString(), adresse, instanz, titel, vapid, Krypto.neu(), code = code)
                Ablage.sichern(this, k)
                Push.bestellen(this, k)
                erlaubnisHolen()
            }
            .show()
    }

    private fun entfernen(k: Kopplung) {
        Push.abbestellen(this, k)
        Ablage.entfernen(this, k.marke)
        thread { runCatching { k.loesen() } }
    }

    private fun darfMelden() = Klingeln.dienst(this).areNotificationsEnabled()
    private fun darfGross() = Build.VERSION.SDK_INT < 34 || Klingeln.dienst(this).canUseFullScreenIntent()

    private fun erlaubnisHolen() {
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        }
    }

    override fun onRequestPermissionsResult(nr: Int, namen: Array<out String>, ergebnis: IntArray) = zeichnen()

    private fun einstellung(was: String, kanal: Boolean = false) {
        val i = Intent(was).putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
        if (kanal) i.putExtra(Settings.EXTRA_CHANNEL_ID, Klingeln.KANAL)
        if (was == Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT) i.data = Uri.parse("package:$packageName")
        runCatching { startActivity(i) }
    }

    private fun zeichnen() {
        val dp = resources.displayMetrics.density
        val rand = (20 * dp).toInt()
        val spalte = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(rand, rand, rand, rand) }
        fun text(t: String, groesse: Float = 16f) = spalte.addView(
            TextView(this).apply { text = t; textSize = groesse; setPadding(0, rand / 2, 0, rand / 4) },
        )
        fun knopf(t: Int, was: () -> Unit) = spalte.addView(
            Button(this).apply { setText(t); isAllCaps = false; setOnClickListener { was() } },
        )

        text(getString(R.string.erklaerung))
        if (!darfMelden()) {
            text(getString(R.string.melden_fehlt))
            knopf(R.string.erlauben) { einstellung(Settings.ACTION_APP_NOTIFICATION_SETTINGS) }
        }
        if (Build.VERSION.SDK_INT >= 34 && !darfGross()) {
            text(getString(R.string.gross_fehlt))
            knopf(R.string.erlauben) { einstellung(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT) }
        }
        val alle = Ablage.alle(this)
        if (alle.isEmpty()) text(getString(R.string.noch_nichts))
        for (k in alle) {
            text(k.titel, 20f)
            text(
                when {
                    k.fehler != null -> "⚠ ${k.fehler}"
                    k.geraet != null -> getString(R.string.gekoppelt, k.person.orEmpty(), Uri.parse(k.server).host)
                    else -> getString(R.string.laeuft)
                },
            )
            if (k.geraet != null) knopf(R.string.probe) { probe(k) }
            knopf(R.string.trennen) { entfernen(k) }
        }
        text("")
        knopf(R.string.ton) { einstellung(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS, kanal = true) }
        knopf(R.string.lizenzen) {
            AlertDialog.Builder(this)
                .setMessage(assets.open("lizenzen.txt").use { it.readBytes().decodeToString() })
                .setPositiveButton(android.R.string.ok, null)
                .show()
        }

        setContentView(ScrollView(this).apply {
            addView(spalte)
            // Ab Android 15 zeichnet jede App unter die Leisten.
            setOnApplyWindowInsetsListener { v, i ->
                if (Build.VERSION.SDK_INT >= 30) {
                    val b = i.getInsets(WindowInsets.Type.systemBars())
                    v.setPadding(b.left, b.top, b.right, b.bottom)
                }
                i
            }
        })
    }

    private fun probe(k: Kopplung) {
        thread {
            val meldung = try {
                getString(if (k.probe()) R.string.probe_kommt else R.string.probe_scheitert)
            } catch (e: Exception) {
                if (e is ServerFehler && e.status == 404) {
                    // In der Web-App abgemeldet: Die Kopplung gibt es nicht mehr.
                    k.geraet = null
                    k.fehler = getString(R.string.abgemeldet)
                    Ablage.sichern(this, k)
                }
                e.message ?: getString(R.string.kein_netz)
            }
            runOnUiThread { Toast.makeText(this, meldung, Toast.LENGTH_LONG).show() }
        }
    }

    companion object {
        private var offen: WeakReference<HauptActivity>? = null

        fun auffrischen() {
            val da = offen?.get() ?: return
            da.runOnUiThread { if (!da.isDestroyed) da.zeichnen() }
        }
    }
}
