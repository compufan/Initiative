package org.initiative.klingel

import java.math.BigInteger
import java.nio.ByteBuffer
import java.security.AlgorithmParameters
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.SecureRandom
import java.security.interfaces.ECPrivateKey
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPrivateKeySpec
import java.security.spec.ECPublicKeySpec
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/** Web Push entschlüsseln (RFC 8291 und RFC 8188, `aes128gcm`). */
object Krypto {
    class Schluessel(val geheim: ByteArray, val oeffentlich: ByteArray, val auth: ByteArray)

    private val kurve: ECParameterSpec = AlgorithmParameters.getInstance("EC")
        .apply { init(ECGenParameterSpec("secp256r1")) }
        .getParameterSpec(ECParameterSpec::class.java)

    fun neu(): Schluessel {
        val paar = KeyPairGenerator.getInstance("EC")
            .apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
        val punkt = (paar.public as ECPublicKey).w
        return Schluessel(
            zahl32((paar.private as ECPrivateKey).s),
            byteArrayOf(4) + zahl32(punkt.affineX) + zahl32(punkt.affineY),
            ByteArray(16).also { SecureRandom().nextBytes(it) },
        )
    }

    /** Wirft, wenn die Nachricht nicht für diesen Schlüssel ist oder verändert wurde. */
    fun oeffnen(s: Schluessel, nachricht: ByteArray): ByteArray {
        val b = ByteBuffer.wrap(nachricht)
        val salz = ByteArray(16).also { b.get(it) }
        b.getInt() // Satzlänge: Web Push hat immer genau einen Satz.
        val absender = ByteArray(b.get().toInt() and 0xff).also { b.get(it) }
        require(absender.size == 65 && absender[0].toInt() == 4)
        val inhalt = ByteArray(b.remaining()).also { b.get(it) }

        val fabrik = KeyFactory.getInstance("EC")
        val punkt = ECPoint(
            BigInteger(1, absender.copyOfRange(1, 33)),
            BigInteger(1, absender.copyOfRange(33, 65)),
        )
        val gemeinsam = KeyAgreement.getInstance("ECDH").run {
            init(fabrik.generatePrivate(ECPrivateKeySpec(BigInteger(1, s.geheim), kurve)))
            doPhase(fabrik.generatePublic(ECPublicKeySpec(punkt, kurve)), true)
            generateSecret()
        }
        val ikm = hkdf(s.auth, gemeinsam, "WebPush: info\u0000".toByteArray() + s.oeffentlich + absender, 32)
        val cek = hkdf(salz, ikm, "Content-Encoding: aes128gcm\u0000".toByteArray(), 16)
        val nonce = hkdf(salz, ikm, "Content-Encoding: nonce\u0000".toByteArray(), 12)
        val klar = Cipher.getInstance("AES/GCM/NoPadding").run {
            init(Cipher.DECRYPT_MODE, SecretKeySpec(cek, "AES"), GCMParameterSpec(128, nonce))
            doFinal(inhalt)
        }
        // Hinter dem Text: eine 2, dann nur Nullen.
        val ende = klar.indexOfLast { it.toInt() != 0 }
        require(ende >= 0 && klar[ende].toInt() == 2)
        return klar.copyOf(ende)
    }

    private fun hkdf(salz: ByteArray, ikm: ByteArray, info: ByteArray, laenge: Int): ByteArray {
        val prk = hmac(salz, ikm)
        return hmac(prk, info + 1).copyOf(laenge)
    }

    private fun hmac(schluessel: ByteArray, daten: ByteArray): ByteArray =
        Mac.getInstance("HmacSHA256").run { init(SecretKeySpec(schluessel, "HmacSHA256")); doFinal(daten) }

    private fun zahl32(z: BigInteger): ByteArray {
        val roh = z.toByteArray()
        return ByteArray(32).also {
            val n = minOf(32, roh.size)
            roh.copyInto(it, 32 - n, roh.size - n)
        }
    }
}
