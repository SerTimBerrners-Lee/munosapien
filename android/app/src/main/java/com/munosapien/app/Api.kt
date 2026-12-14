package com.munosapien.app

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.core.content.edit
import java.io.IOException
import java.security.KeyStore
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject

class SecretBox(context: Context) {
    private val storage = context.getSharedPreferences("private", Context.MODE_PRIVATE)
    private val key: SecretKey by lazy {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        store.getKey("muno", null) as? SecretKey
            ?: KeyGenerator.getInstance("AES", "AndroidKeyStore").run {
                init(
                    KeyGenParameterSpec.Builder(
                            "muno",
                            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                        )
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .build()
                )
                generateKey()
            }
    }

    operator fun get(field: String): String? {
        val text = storage.getString(field, null) ?: return null
        return runCatching {
            val value = Base64.decode(text, Base64.NO_WRAP)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, value, 0, 12))
            cipher.updateAAD(field.toByteArray())
            String(cipher.doFinal(value, 12, value.size - 12), Charsets.UTF_8)
        }
            .getOrNull()
    }

    operator fun set(field: String, text: String?) {
        if (text.isNullOrEmpty()) {
            storage.edit { remove(field) }
            return
        }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        cipher.updateAAD(field.toByteArray())
        val bytes = cipher.iv + cipher.doFinal(text.toByteArray())
        storage.edit { putString(field, Base64.encodeToString(bytes, Base64.NO_WRAP)) }
    }
}

class HttpFailure(val status: Int, message: String) : IOException(message)

class Api(private val secrets: SecretBox) {
    private val client =
        OkHttpClient.Builder()
            .callTimeout(18, TimeUnit.SECONDS)
            .pingInterval(20, TimeUnit.SECONDS)
            .followRedirects(false)
            .build()

    @Volatile private var token = secrets["login"]
    val authorized
        get() = token != null

    fun login(value: String?) {
        secrets["login"] = value
        token = value
    }

    private fun build(path: String): Request.Builder {
        val builder =
            Request.Builder()
                .url(BuildConfig.BASE_URL + "/api" + path)
                .header("X-Muno-Client", "native")
        token?.let { builder.header("Authorization", "Bearer $it") }
        return builder
    }

    private suspend fun bytes(
        path: String,
        method: String = "GET",
        body: RequestBody? = null,
    ): ByteArray =
        withContext(Dispatchers.IO) {
            val request = build(path).header("X-Muno", "android").method(method, body).build()
            client.newCall(request).execute().use { response ->
                val result = response.body?.bytes() ?: byteArrayOf()
                if (!response.isSuccessful) {
                    val error = runCatching {
                        JSONObject(String(result)).getString("error")
                    }
                        .getOrNull()
                    throw HttpFailure(response.code, error ?: "Сервис недоступен")
                }
                result
            }
        }

    suspend fun get(path: String) = JSONObject(String(bytes(path)))

    suspend fun list(path: String) = JSONArray(String(bytes(path))).objects()

    suspend fun post(
        path: String,
        body: JSONObject = JSONObject(),
        method: String = "POST",
    ): JSONObject {
        val payload = body.toString().toRequestBody("application/json".toMediaType())
        return JSONObject(String(bytes(path, method, payload)))
    }

    suspend fun frame(id: String) = bytes("/orders/$id/frame")

    suspend fun share(id: String, data: ByteArray) {
        val body =
            MultipartBody.Builder()
                .setType(MultipartBody.FORM)
                .addFormDataPart(
                    "image",
                    "preview.jpg",
                    data.toRequestBody("image/jpeg".toMediaType()),
                )
                .build()
        bytes("/orders/$id/frame", "POST", body)
    }

    fun listen(update: (JSONObject) -> Unit, disconnected: () -> Unit): WebSocket {
        return client.newWebSocket(
            build("/ws").build(),
            object : WebSocketListener() {
                override fun onMessage(webSocket: WebSocket, text: String) {
                    runCatching { update(JSONObject(text)) }
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    disconnected()
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    disconnected()
                }
            },
        )
    }

    fun close() {
        client.dispatcher.cancelAll()
    }
}
