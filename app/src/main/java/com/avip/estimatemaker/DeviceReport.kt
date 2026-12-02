package com.avip.estimatemaker

import android.content.Context
import android.os.Build
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * Tells the office which app version this phone runs, the phone model and Android version, so the
 * founders can see on the ERP who needs an update. Sent when the app opens: at once if
 * anything changed, otherwise at most every six hours. Nothing else about the phone is read.
 */
object DeviceReport {
    private const val URL_ERP = "https://erp.avipsolar.in/api/device"
    private const val PREFS = "device_report"
    @Volatile private var busy = false

    // this app asks for no phone permissions, so there is nothing to report but the version and the phone
    private fun perms(c: Context): JSONObject = JSONObject()

    fun send(context: Context) {
        val c = context.applicationContext
        val token = if (Session.isTeam(c)) Session.token(c) else ""
        if (token.isBlank() || busy) return
        val p = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val id = p.getString("id", null) ?: java.util.UUID.randomUUID().toString().also { p.edit().putString("id", it).apply() }
        val body = JSONObject().put("kind", "device").put("app", "circle").put("installId", id).put("appVersion", AppInfo.versionName(c))
            .put("model", listOf(Build.MANUFACTURER, Build.MODEL).filter { !it.isNullOrBlank() }.joinToString(" "))
            .put("android", Build.VERSION.RELEASE ?: "").put("perms", perms(c))
        val sign = body.toString() + "|" + token.hashCode()
        if (sign == p.getString("sent", "") && System.currentTimeMillis() - p.getLong("at", 0L) < 6 * 3_600_000L) return
        busy = true
        Thread {
            try {
                val con = (URL(URL_ERP).openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"; doOutput = true; connectTimeout = 15000; readTimeout = 20000
                    setRequestProperty("Content-Type", "text/plain;charset=utf-8")
                }
                con.outputStream.use { it.write(JSONObject(body.toString()).put("token", token).toString().toByteArray(Charsets.UTF_8)) }
                val ok = con.responseCode == 200 && JSONObject(con.inputStream.bufferedReader().use { it.readText() }).optBoolean("ok")
                con.disconnect()
                if (ok) p.edit().putString("sent", sign).putLong("at", System.currentTimeMillis()).apply()
            } catch (_: Exception) { // no internet: the next opening tries again
            } finally { busy = false }
        }.start()
    }
}
