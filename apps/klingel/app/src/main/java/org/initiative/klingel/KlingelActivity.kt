package org.initiative.klingel

import android.app.Activity
import android.app.KeyguardManager
import android.content.Intent
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.Space
import android.widget.TextView
import java.lang.ref.WeakReference

/** Der ankommende Anruf, bildschirmfüllend und über dem Sperrbildschirm. */
class KlingelActivity : Activity() {
    private var anruf: Anruf? = null
    private val uhr = Handler(Looper.getMainLooper())

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        offen = WeakReference(this)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        zeigen(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        zeigen(intent)
    }

    override fun onDestroy() {
        uhr.removeCallbacksAndMessages(null)
        super.onDestroy()
    }

    private fun zeigen(i: Intent) {
        val a = Anruf.aus(i) ?: return finish()
        anruf = a
        if (i.action == "annehmen") return annehmen(a)
        // Inzwischen vorbei (alte Mitteilung, später geöffnet)?
        if (Klingeln.dienst(this).activeNotifications.none { it.tag == a.id }) return finish()
        uhr.removeCallbacksAndMessages(null)
        uhr.postDelayed({ finish() }, Klingeln.HOECHSTENS_MS)

        val dp = resources.displayMetrics.density
        fun text(t: String, groesse: Float) = TextView(this).apply {
            text = t; textSize = groesse; gravity = Gravity.CENTER; setTextColor(Color.WHITE)
        }
        fun knopf(t: Int, farbe: String, was: () -> Unit) = Button(this).apply {
            setText(t); textSize = 18f; isAllCaps = false; setTextColor(Color.WHITE)
            background = GradientDrawable().apply { setColor(Color.parseColor(farbe)); cornerRadius = 40 * dp }
            setOnClickListener { was() }
        }
        val reihe = LinearLayout(this).apply {
            val breit = LinearLayout.LayoutParams(0, (72 * dp).toInt(), 1f)
            addView(knopf(R.string.ablehnen, "#C62828") { Klingeln.ablehnen(applicationContext, a); finish() }, breit)
            addView(Space(context), LinearLayout.LayoutParams((24 * dp).toInt(), 1))
            addView(knopf(R.string.annehmen, "#2E7D32") { annehmen(a) }, breit)
        }
        setContentView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#12202B"))
            val r = (28 * dp).toInt()
            setPadding(r, 3 * r, r, 2 * r)
            addView(text(a.titel, 30f), LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
            addView(text(a.text, 18f).apply { setPadding(0, r / 2, 0, 0) }, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
            addView(Space(context), LinearLayout.LayoutParams(1, 0, 1f))
            addView(reihe, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        })
    }

    private fun annehmen(a: Anruf) {
        // Still, sobald jemand annimmt – auch während des Entsperrens.
        Klingeln.dienst(this).cancel(a.id, 1)
        if (!Klingeln.gesperrt(this)) return weiter(a)
        getSystemService(KeyguardManager::class.java).requestDismissKeyguard(
            this,
            object : KeyguardManager.KeyguardDismissCallback() {
                override fun onDismissSucceeded() = weiter(a)
                override fun onDismissError() = weiter(a)
            },
        )
    }

    private fun weiter(a: Anruf) {
        if (a.id == Klingeln.PROBE) Klingeln.aus(this, a.id) else Klingeln.oeffnen(this, a)
        finish()
    }

    companion object {
        private var offen: WeakReference<KlingelActivity>? = null

        fun schliessen(id: String) {
            val da = offen?.get() ?: return
            da.runOnUiThread { if (da.anruf?.id == id) da.finish() }
        }
    }
}
