package org.initiative.klingel

import android.content.Context
import android.os.Build
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

private const val B64 = Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP

fun b64(roh: ByteArray): String = Base64.encodeToString(roh, B64)
fun unb64(text: String): ByteArray = Base64.decode(text, B64)

/** Eine Instanz auf einem Server, mit der diese App gekoppelt ist (oder gerade wird). */
class Kopplung(
    /** Kennung des Abos beim Push-Dienst. */
    val marke: String,
    val server: String,
    val instanz: String,
    val titel: String,
    val vapid: String,
    val schluessel: Krypto.Schluessel,
    /** Nur, bis der Server die Kopplung bestätigt hat. */
    var code: String? = null,
    var geraet: String? = null,
    var adresse: String? = null,
    var person: String? = null,
    var fehler: String? = null,
) {
    private val auth get() = b64(schluessel.auth)

    fun koppeln(neueAdresse: String) {
        val antwort = post(
            "/klingel/koppeln",
            JSONObject()
                .put("code", code)
                .put("endpoint", neueAdresse)
                .put("p256dh", b64(schluessel.oeffentlich))
                .put("auth", auth)
                .put("geraet", Build.MODEL),
        )
        geraet = antwort.getString("geraet")
        person = antwort.optString("name")
        adresse = neueAdresse
        code = null
        fehler = null
    }

    fun adresseMelden(neueAdresse: String) {
        post("/klingel/adresse", ausweis().put("endpoint", neueAdresse))
        adresse = neueAdresse
        fehler = null
    }

    fun probe(): Boolean = post("/klingel/probe", ausweis()).optBoolean("zugestellt")

    fun loesen() {
        if (geraet != null) post("/klingel/loesen", ausweis())
    }

    /** `false` nur, wenn der Server das sicher weiß. Bestätigt zugleich, dass es hier klingelt. */
    fun klingeltNoch(nachweis: JSONObject): Boolean = try {
        post("/push/klingelt", JSONObject(nachweis.toString()).put("geraet", geraet), 2_500)
            .optBoolean("klingelt", true)
    } catch (_: Exception) {
        true
    }

    fun ablehnen(nachweis: JSONObject) {
        post("/push/ablehnen", nachweis)
    }

    private fun ausweis() = JSONObject().put("geraet", geraet).put("auth", auth)

    private fun post(weg: String, daten: JSONObject, frist: Int = 12_000): JSONObject {
        val c = URL("$server/api/v1$weg").openConnection() as HttpURLConnection
        try {
            c.requestMethod = "POST"
            c.connectTimeout = frist
            c.readTimeout = frist
            c.instanceFollowRedirects = false
            c.doOutput = true
            c.setRequestProperty("content-type", "application/json")
            if (instanz.isNotEmpty()) c.setRequestProperty("x-initiative-instanz", instanz)
            c.outputStream.use { it.write(daten.toString().toByteArray()) }
            val status = c.responseCode
            val text = (if (status < 400) c.inputStream else c.errorStream)?.use { it.readBytes().decodeToString() } ?: ""
            if (status >= 300) throw ServerFehler(status, meldung(text) ?: "HTTP $status")
            return if (text.isBlank()) JSONObject() else JSONObject(text)
        } finally {
            c.disconnect()
        }
    }

    private fun meldung(text: String): String? = runCatching {
        val o = JSONObject(text)
        val e = o.opt("error")
        (if (e is JSONObject) e.optString("message") else o.optString("message")).ifBlank { null }
    }.getOrNull()

    fun json(): JSONObject = JSONObject()
        .put("marke", marke).put("server", server).put("instanz", instanz).put("titel", titel)
        .put("vapid", vapid)
        .put("geheim", b64(schluessel.geheim)).put("oeffentlich", b64(schluessel.oeffentlich)).put("auth", auth)
        .putOpt("code", code).putOpt("geraet", geraet).putOpt("adresse", adresse)
        .putOpt("person", person).putOpt("fehler", fehler)

    companion object {
        fun aus(o: JSONObject) = Kopplung(
            o.getString("marke"), o.getString("server"), o.getString("instanz"), o.getString("titel"),
            o.getString("vapid"),
            Krypto.Schluessel(unb64(o.getString("geheim")), unb64(o.getString("oeffentlich")), unb64(o.getString("auth"))),
            o.opt("code") as? String, o.opt("geraet") as? String, o.opt("adresse") as? String,
            o.opt("person") as? String, o.opt("fehler") as? String,
        )
    }
}

class ServerFehler(val status: Int, meldung: String) : Exception(meldung)

/** Alle Kopplungen, als ein Eintrag: Schreiben ersetzt immer das Ganze. */
object Ablage {
    private fun speicher(c: Context) = c.getSharedPreferences("klingel", Context.MODE_PRIVATE)

    @Synchronized
    fun alle(c: Context): List<Kopplung> {
        val liste = JSONArray(speicher(c).getString("kopplungen", "[]"))
        return (0 until liste.length()).map { Kopplung.aus(liste.getJSONObject(it)) }
    }

    fun mit(c: Context, marke: String): Kopplung? = alle(c).find { it.marke == marke }

    @Synchronized
    fun sichern(c: Context, k: Kopplung) = schreiben(c, alle(c).filter { it.marke != k.marke } + k)

    @Synchronized
    fun entfernen(c: Context, marke: String) = schreiben(c, alle(c).filter { it.marke != marke })

    private fun schreiben(c: Context, liste: List<Kopplung>) {
        speicher(c).edit().putString("kopplungen", JSONArray(liste.map { it.json() }).toString()).commit()
        HauptActivity.auffrischen()
    }
}
