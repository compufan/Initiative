package org.initiative.klingel

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.util.Base64

class KryptoTest {
    private fun b(t: String) = Base64.getUrlDecoder().decode(t)

    /** Das Beispiel aus RFC 8291, Anhang A. */
    private val s = Krypto.Schluessel(
        b("q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94"),
        b("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"),
        b("BTBZMqHH6r4Tts7J_aSIgg"),
    )
    private val nachricht = b(
        "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6Tlz" +
            "AC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    )

    @Test
    fun rfcBeispiel() =
        assertEquals("When I grow up, I want to be a watermelon", Krypto.oeffnen(s, nachricht).decodeToString())

    @Test
    fun veraendertOderFremdScheitert() {
        val kaputt = nachricht.clone().also { it[it.size - 1] = (it.last() + 1).toByte() }
        assertThrows(Exception::class.java) { Krypto.oeffnen(s, kaputt) }
        assertThrows(Exception::class.java) { Krypto.oeffnen(Krypto.neu(), nachricht) }
    }
}
