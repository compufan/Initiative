package org.initiative.klingel

import android.app.AlertDialog
import android.app.Application
import android.app.Notification
import android.content.Intent
import android.net.Uri
import android.os.Looper
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowDialog
import java.util.Base64

/** Der Weg vom Koppeln bis zum Annehmen, auf einem nachgestellten Android. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [26, 34])
class AblaufTest {
    private val c: Application = RuntimeEnvironment.getApplication()
    private val id = "01a03dcd-7ceb-7461-9219-40a0f23da7f7"

    private fun b(t: String) = Base64.getUrlDecoder().decode(t)
    private fun ruhe() = shadowOf(Looper.getMainLooper()).idle()

    private fun kopplung() = Kopplung(
        "marke", "https://127.0.0.1:1", "orden", "Orden", "vapid",
        Krypto.Schluessel(
            b("q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94"),
            b("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"),
            b("BTBZMqHH6r4Tts7J_aSIgg"),
        ),
        geraet = "g",
    ).also { Ablage.sichern(c, it) }

    private fun anruf() = Anruf("marke", id, "Anna", "Videoanruf", "/chats/c1?anruf=$id", JSONObject().put("anruf", id).put("nachweis", "Ab_-9"))

    /** `pruefwert_fuer_die_app` in `apps/api/tests/klingel_app.rs`: so verschlüsselt der Server. */
    @Test
    fun liestWasDerServerVerschluesselt() {
        val klar = JSONObject(Krypto.oeffnen(kopplung().schluessel, b("trfqIfaUqx8uTD3e2Gu4NwAAEABBBBK1eQ4yz06UHN-QMjZyJTi3-B2qtJ3Kph_j9OdjpYDYhEY-oidzCXQizBWixHXNT8JIF167dAOH3PUybzFwMWIszw_hsK4DsIC_iDQzqJ-eBw9_vyRUJucDy1UhVWXDafsjHEz5gnGntfykYzObB4I0AMdz3gl3X-uQXc9pP04g5c7WqpLyJ3ctVp48xi82TDi9sGlrQ0WrV8O3RqepYiSxz1SUsDwj54U8eONwEKcPDp2AA8YNItSnojxpI1KjNuOtz4odn3vXnc_0p0HOXv51ArF8oVBwLVn8_LGmeMGElS1bIAlir5xiT34jRXX0k0OZ82L98cxXUAF2f4lb6EkaAj0RsObSgr9swarMk_1ZuAF2OEJyZj1topDtmpDuP3bIEggWuqgVMA-hxTpbp9ZUc0TjA5EC8Aea8RBHTKW_SAZl7ZYvl22i8fGReCrO9g")).decodeToString())
        assertEquals("anruf", klar.getString("kind"))
        assertEquals(id, klar.getJSONObject("klingeln").getString("anruf"))
    }

    @Test
    fun koppelnFragtErstNach() {
        val adresse = "initiativeklingel://koppeln?server=https%3A%2F%2Fchat.example&instanz=orden&titel=Mein%20Orden&code=abc&vapid=BV"
        Robolectric.buildActivity(HauptActivity::class.java, Intent(Intent.ACTION_VIEW, Uri.parse(adresse))).setup()
        assertTrue(Ablage.alle(c).isEmpty())
        (ShadowDialog.getLatestDialog() as AlertDialog).getButton(AlertDialog.BUTTON_POSITIVE).performClick()
        ruhe()
        val k = Ablage.alle(c).single()
        assertEquals("https://chat.example", k.server)
        assertEquals("Mein Orden", k.titel)
        assertEquals("abc", k.code)
        val bestellt = shadowOf(c).broadcastIntents.single { it.action == "org.unifiedpush.android.distributor.REGISTER" }
        assertEquals(c.packageName, bestellt.`package`)
        assertEquals(k.marke, bestellt.getStringExtra("token"))
    }

    @Test
    fun ohneHttpsKeineKopplung() {
        val adresse = "initiativeklingel://koppeln?server=http%3A%2F%2Fchat.example&code=abc&vapid=BV"
        Robolectric.buildActivity(HauptActivity::class.java, Intent(Intent.ACTION_VIEW, Uri.parse(adresse))).setup()
        assertEquals(null, ShadowDialog.getLatestDialog())
    }

    @Test
    fun klingeltDurchgehendUndHoertAuf() {
        kopplung()
        Klingeln.an(c, anruf())
        val m = shadowOf(Klingeln.dienst(c)).allNotifications.single()
        assertEquals(Notification.CATEGORY_CALL, m.category)
        assertTrue(m.flags and Notification.FLAG_INSISTENT != 0)
        assertTrue(m.fullScreenIntent != null)
        assertTrue(Klingeln.bekannt(c, id))

        val seite = Robolectric.buildActivity(KlingelActivity::class.java, anruf().in_(Intent("zeigen"))).setup().get()
        assertFalse(seite.isFinishing)
        Klingeln.aus(c, id)
        ruhe()
        assertTrue(seite.isFinishing)
        assertTrue(shadowOf(Klingeln.dienst(c)).allNotifications.isEmpty())
    }

    @Test
    fun annehmenOeffnetDenAnrufInDerRichtigenInstanz() {
        kopplung()
        Klingeln.an(c, anruf())
        Robolectric.buildActivity(KlingelActivity::class.java, anruf().in_(Intent("annehmen"))).setup()
        assertEquals(
            "https://127.0.0.1:1/i/orden/chats/c1?anruf=$id&annehmen=$id.Ab_-9",
            shadowOf(c).nextStartedActivity.dataString,
        )
        assertTrue(shadowOf(Klingeln.dienst(c)).allNotifications.isEmpty())
    }
}
