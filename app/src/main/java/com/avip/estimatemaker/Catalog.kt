package com.avip.estimatemaker

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/**
 * Prices, settings, photos and HSN codes come from the AVIP Solar ERP (erp.avipsolar.in),
 * where the founders publish them; if it cannot be reached, from the AVIP Google Sheet,
 * which keeps a copy. Both are read as CSV in the same shape. The last good copy is kept
 * on the phone, so the app still works offline.
 */
object Catalog {

    private const val SHEET_ID = "1TEhXDY6fUY93h63IZzhWFwxA0pXwFkNflybA9hO9DVc"
    private const val PRICES_TAB = "App Prices"
    private const val SETTINGS_TAB = "App Settings"
    private const val PHOTOS_TAB = "Product Photos"
    private const val HSN_TAB = "HSN Codes"

    /** A row of the "HSN Codes" tab: category, optional word in the product name, code. */
    private class HsnRule(val category: String, val word: String, val code: String)
    @Volatile private var hsnRules: List<HsnRule> = emptyList()

    /** Old-style row of the "Product Photos" tab: all [words] must appear in a product. */
    private class PhotoRule(val words: List<String>, val url: String)
    @Volatile private var photoRules: List<PhotoRule> = emptyList()
    /** New-style "Product Photos" tab: one row per product, keyed by its App Prices ID. */
    @Volatile private var photoById: Map<String, String> = emptyMap()
    @Volatile private var photoByName: Map<String, String> = emptyMap()
    @Volatile private var productWisePhotos = false

    @Volatile var products: List<Product> = emptyList()
        private set
    @Volatile var settings: AppSettings = AppSettings(emptyMap())
        private set
    @Volatile var updatedAt: Long = 0L
        private set
    @Volatile var isLive: Boolean = false
        private set

    val isLoaded get() = products.isNotEmpty()

    private const val ERP = "https://erp.avipsolar.in/api/circle/"

    private fun erpFile(tab: String) = when (tab) {
        PRICES_TAB -> "prices.csv"
        SETTINGS_TAB -> "settings.csv"
        PHOTOS_TAB -> "photos.csv"
        else -> "hsn.csv"
    }

    /** One tab: from the ERP, or from the sheet when the ERP does not have it (yet) or cannot be reached. */
    private fun fetchTab(tab: String): String =
        try {
            download(ERP + erpFile(tab)).also { if (!it.trimStart().startsWith("\"")) error("not a list") }
        } catch (_: Exception) {
            download(url(tab))
        }

    private fun url(tab: String) =
        "https://docs.google.com/spreadsheets/d/$SHEET_ID/gviz/tq?tqx=out:csv&headers=1&sheet=" +
            URLEncoder.encode(tab, "UTF-8").replace("+", "%20")

    private fun pricesFile(c: Context) = File(c.filesDir, "prices.csv")
    private fun settingsFile(c: Context) = File(c.filesDir, "settings.csv")
    private fun photosFile(c: Context) = File(c.filesDir, "photos.csv")
    private fun hsnFile(c: Context) = File(c.filesDir, "hsn.csv")

    /** Loads the copy saved on the phone. Returns false if there is none. */
    fun loadCached(context: Context): Boolean {
        val p = pricesFile(context)
        val s = settingsFile(context)
        if (!p.exists()) return false
        return try {
            apply(p.readText(), if (s.exists()) s.readText() else "")
            updatedAt = p.lastModified()
            isLive = false
            photosFile(context).takeIf { it.exists() }?.let { photoRules = parsePhotos(it.readText()) }
            hsnFile(context).takeIf { it.exists() }?.let { hsnRules = parseHsn(it.readText()) }
            true
        } catch (_: Exception) {
            false
        }
    }

    /** Downloads fresh prices from the sheet. Returns true on success. */
    suspend fun refresh(context: Context): Boolean = withContext(Dispatchers.IO) {
        try {
            val prices = fetchTab(PRICES_TAB)
            val sets = fetchTab(SETTINGS_TAB)
            apply(prices, sets) // throws if the data is unusable, keeping the old copy
            pricesFile(context).writeText(prices)
            settingsFile(context).writeText(sets)
            try {
                val photos = fetchTab(PHOTOS_TAB)
                photoRules = parsePhotos(photos)
                photosFile(context).writeText(photos)
            } catch (_: Exception) {
            }
            try {
                val hsn = fetchTab(HSN_TAB)
                val rules = parseHsn(hsn)
                if (rules.isNotEmpty()) { hsnRules = rules; hsnFile(context).writeText(hsn) }
            } catch (_: Exception) {
            }
            updatedAt = System.currentTimeMillis()
            isLive = true
            Cart.reprice(context)
            markChanges(context)
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun download(address: String): String {
        val conn = URL(address).openConnection() as HttpURLConnection
        conn.connectTimeout = 10000
        conn.readTimeout = 15000
        conn.instanceFollowRedirects = true
        try {
            if (conn.responseCode != 200) error("HTTP ${conn.responseCode}")
            return conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
        } finally {
            conn.disconnect()
        }
    }

    private fun apply(pricesCsv: String, settingsCsv: String) {
        val list = parseProducts(pricesCsv)
        if (list.isEmpty()) error("no products")
        products = list
        settings = parseSettings(settingsCsv)
    }

    fun byId(id: String?): Product? = products.firstOrNull { it.id == id }

    /**
     * Versions of the same item shown on one card:
     * packet + loose (e.g. "20 mm PVC Elbows" per packet and per piece), or
     * single panel + pallet (same brand). Returns just [p] when it has no partner.
     */
    fun variantsOf(p: Product): List<Product> {
        if (p.group.isBlank()) return listOf(p)
        val same = products.filter { it.category == p.category && it.group == p.group }
        if (!p.isPallet) {
            // Coil / packet pairs with its loose rate of the same brand (Finolex 4.0 mm AC coil with
            // Finolex 4.0 mm AC per mtr, even when Srinilink also has a 4.0 mm AC coil).
            val sameBrand = same.filter { it.brand == p.brand }
            val loose = sameBrand.filter { it.isLoose }
            val packs = sameBrand.filter { !it.isLoose && !it.isPallet }
            if (loose.size == 1 && packs.size == 1 && (p.isLoose || p == packs[0])) return packs + loose
        }
        if (!p.isLoose) {
            // Same brand and same panel size: Adani Topcon 625 Wp pairs with its own pallet
            // rate, 620 Wp with its own.
            val brand = same.filter { it.brand == p.brand && !it.isLoose && it.wp == p.wp }
            val singles = brand.filter { !it.isPallet }
            val pallets = brand.filter { it.isPallet }
            if (singles.size == 1 && pallets.size == 1) return singles + pallets
        }
        return listOf(p)
    }

    private fun tokens(text: String): Set<String> =
        text.lowercase().split(Regex("[^a-z0-9.]+")).map { it.trim('.') }.filter { it.isNotBlank() }.toSet()

    /**
     * Photo link for a product ("" = show the category icon).
     * Product-wise tab: the row with this product's ID, else the same product + brand
     * (when only the category name changed). Old keyword tab: the rule with the most words.
     */
    fun photoFor(p: Product): String {
        if (productWisePhotos) {
            return photoById[p.photoId.ifBlank { p.id }]
                ?: photoByName[nameKey(p.name, p.brand)]
                ?: ""
        }
        val have = tokens("${p.category} ${p.brand} ${p.name}")
        var best: PhotoRule? = null
        for (r in photoRules) {
            if (r.words.isNotEmpty() && have.containsAll(r.words) &&
                (best == null || r.words.size > best.words.size)) best = r
        }
        return best?.url ?: ""
    }

    private fun nameKey(product: String, brand: String) =
        "$product|$brand".lowercase().replace(Regex("\\s+"), " ").trim()

    /** After a manager sets a photo from the app: show it straight away. */
    fun setLocalPhoto(p: Product, url: String) {
        val id = p.photoId.ifBlank { p.id }
        photoById = photoById.toMutableMap().apply { if (url.isBlank()) remove(id) else put(id, url) }
        photoByName = photoByName.toMutableMap().apply { if (url.isBlank()) remove(nameKey(p.name, p.brand)) else put(nameKey(p.name, p.brand), url) }
        productWisePhotos = true
    }

    private fun parseHsn(csv: String): List<HsnRule> = Csv.parse(csv).drop(1).mapNotNull { r ->
        val cat = r.getOrNull(0)?.trim().orEmpty()
        val code = r.getOrNull(2)?.trim().orEmpty().removeSuffix(".0")
        if (cat.isBlank() || code.isBlank()) null else HsnRule(cat.lowercase(), r.getOrNull(1)?.trim().orEmpty().lowercase(), code)
    }

    /**
     * HSN/SAC code from the "HSN Codes" tab: a row for this category whose word is in the
     * product name wins (the longest word first), else the category's own row, else "".
     */
    fun hsnFor(category: String, name: String): String {
        val cat = category.trim().lowercase()
        val n = name.lowercase()
        val rows = hsnRules.filter { it.category == cat }
        return rows.filter { it.word.isNotBlank() && Regex("\\b" + Regex.escape(it.word)).containsMatchIn(n) }
            .maxByOrNull { it.word.length }?.code
            ?: rows.firstOrNull { it.word.isBlank() }?.code
            ?: ""
    }

    private fun parsePhotos(csv: String): List<PhotoRule> {
        val rows = Csv.parse(csv)
        val head = rows.firstOrNull()?.map { it.trim().lowercase() } ?: emptyList()
        if (head.firstOrNull() == "product id") {
            val cUrl = head.indexOf("photo url").takeIf { it >= 0 } ?: 1
            val cProduct = head.indexOf("product")
            val cBrand = head.indexOf("brand")
            val byId = mutableMapOf<String, String>()
            val byName = mutableMapOf<String, String>()
            rows.drop(1).forEach { r ->
                val url = r.getOrNull(cUrl)?.trim().orEmpty()
                if (url.isBlank()) return@forEach
                r.getOrNull(0)?.trim()?.takeIf { it.isNotBlank() }?.let { byId.putIfAbsent(it, url) }
                if (cProduct >= 0) byName.putIfAbsent(nameKey(r.getOrNull(cProduct).orEmpty(), r.getOrNull(cBrand).orEmpty()), url)
            }
            photoById = byId
            photoByName = byName
            productWisePhotos = true
            return emptyList()
        }
        productWisePhotos = false
        return parseKeywordPhotos(rows)
    }

    private fun parseKeywordPhotos(rows: List<List<String>>): List<PhotoRule> =
        rows.drop(1).mapNotNull { r ->
            val words = tokens(r.getOrNull(0) ?: "").toList()
            if (words.isEmpty()) null else PhotoRule(words, (r.getOrNull(1) ?: "").trim())
        }

    /** Categories in the order they first appear in the sheet. */
    fun categories(): List<Category> =
        products.groupBy { it.category }.map { (name, items) ->
            Category(name, items.first().icon, items)
        }

    /** Common Hindi words → the English words used in the price list. */
    private val hindiWords = listOf(
        "पैनल" to "panel", "पेनल" to "panel", "प्लेट" to "panel", "सोलर" to "solar", "सौर" to "solar",
        "तार" to "cable", "वायर" to "wire", "केबल" to "cable", "बैटरी" to "battery", "बेटरी" to "battery",
        "इन्वर्टर" to "inverter", "इनवर्टर" to "inverter", "इन्वर्टर" to "inverter", "इनवर्टर" to "inverter",
        "स्ट्रक्चर" to "structure", "ढांचा" to "structure", "पाइप" to "pipe", "अर्थिंग" to "earthing",
        "नट" to "nut", "बोल्ट" to "bolt", "क्लैंप" to "clamp", "किट" to "kit", "लग" to "lug",
        "टेप" to "tape", "स्क्रू" to "screw", "पेंच" to "screw", "चैनल" to "channel", "एंगल" to "angle",
    )

    /** Lower case, Hindi words translated, "4mm" → "4 mm". Same rule for products and the query. */
    private fun normalize(t: String): String {
        var x = t.lowercase()
        hindiWords.forEach { (hi, en) -> x = x.replace(hi, " $en ") }
        x = x.replace(Regex("(\\d)([a-z])"), "$1 $2").replace(Regex("([a-z])(\\d)"), "$1 $2")
        return x
    }

    private fun editDistance(a: String, b: String): Int {
        val d = IntArray(b.length + 1) { it }
        for (i in 1..a.length) {
            var prev = d[0]; d[0] = i
            for (j in 1..b.length) {
                val tmp = d[j]
                d[j] = minOf(d[j] + 1, d[j - 1] + 1, prev + if (a[i - 1] == b[j - 1]) 0 else 1)
                prev = tmp
            }
        }
        return d[b.length]
    }

    /**
     * Every typed word must match the product: as part of its text, or as a near spelling of one
     * of its words ("finolax" → Finolex, "microteck" → Microtek). Hindi words and "4mm" / "4 mm" work.
     */
    fun search(query: String): List<Product> {
        val words = tokens(normalize(query)).toList()
        if (words.isEmpty()) return emptyList()
        return products.filter { p ->
            val hay = normalize("${p.category} ${p.brand} ${p.name} ${p.spec} ${p.unit}")
            val hayWords = tokens(hay)
            words.all { w ->
                hay.contains(w) || (w.length >= 4 && hayWords.any { h ->
                    h.length >= 3 && editDistance(w, if (h.length > w.length + 2) h.take(w.length) else h) <= (if (w.length >= 7) 2 else 1)
                })
            }
        }
    }

    // ---- price changes since the last visit ----

    /** Product ID → its rate at the last visit (only products whose rate changed since then). */
    @Volatile var priceChanges: Map<String, Double> = emptyMap(); private set
    private var seenAtStart: Map<String, Double>? = null

    /** What buyers compare: ₹/Wp for panels, the unit price for everything else. */
    fun compareRate(p: Product): Double? = if (p.perWp) p.rate else p.unitPrice

    /** Compares today's rates with the ones seen on the last visit, then remembers today's. */
    fun markChanges(context: Context) {
        val prefs = context.applicationContext.getSharedPreferences("seen_prices", Context.MODE_PRIVATE)
        if (seenAtStart == null) {
            seenAtStart = runCatching {
                val o = org.json.JSONObject(prefs.getString("rates", "{}") ?: "{}")
                o.keys().asSequence().associateWith { o.getDouble(it) }
            }.getOrDefault(emptyMap())
        }
        val start = seenAtStart ?: emptyMap()
        val now = products.mapNotNull { p -> compareRate(p)?.let { p.id to it } }.toMap()
        priceChanges = now.mapNotNull { (id, v) -> start[id]?.takeIf { kotlin.math.abs(it - v) > 0.004 }?.let { id to it } }.toMap()
        prefs.edit().putString("rates", org.json.JSONObject(now as Map<*, *>).toString()).apply()
    }

    // ---- parsing ----

    private fun parseProducts(csv: String): List<Product> {
        val rows = Csv.parse(csv)
        if (rows.size < 2) return emptyList()
        val h = rows[0].map { it.trim().lowercase() }
        fun col(vararg names: String) = names.firstNotNullOfOrNull { n ->
            h.indexOf(n).takeIf { it >= 0 }
        } ?: -1
        val cId = col("id"); val cCat = col("category"); val cIcon = col("icon")
        val cName = col("product"); val cBrand = col("brand"); val cSpec = col("spec")
        val cUnit = col("unit"); val cRate = col("rate"); val cBasis = col("rate basis")
        val cWp = col("wp"); val cGst = col("gst %", "gst"); val cMin = col("min qty")
        val cStock = col("in stock"); val cNotes = col("notes")
        val cGroup = col("group"); val cPack = col("pack")
        if (cName < 0 || cRate < 0) return emptyList()

        val seen = mutableMapOf<String, Int>()
        val usedIds = mutableSetOf<String>()
        return rows.drop(1).mapIndexedNotNull { i, r ->
            fun v(c: Int) = if (c in r.indices) r[c].trim() else ""
            val name = v(cName)
            if (name.isBlank()) return@mapIndexedNotNull null
            val stock = v(cStock).lowercase()
            val rawId = v(cId).ifBlank { "ROW${i + 2}" }
            // Two sizes of one product (e.g. Adani Topcon 625 Wp and 620 Wp) share an ID in the
            // sheet: keep them apart in the app so each can be added to an estimate.
            val n = (seen[rawId] ?: 0) + 1
            seen[rawId] = n
            var uniqueId = if (n == 1) rawId else "$rawId | " + v(cSpec).ifBlank { "#$n" }
            if (n > 1 && !usedIds.add(uniqueId)) uniqueId += " #$n"
            usedIds.add(uniqueId)
            Product(
                id = uniqueId,
                photoId = rawId,
                category = v(cCat).ifBlank { "Other Products" },
                icon = v(cIcon).lowercase().ifBlank { "other" },
                name = name,
                brand = v(cBrand),
                spec = v(cSpec),
                unit = v(cUnit).ifBlank { "Pc" },
                rate = number(v(cRate))?.takeIf { it > 0 },
                perWp = v(cBasis).lowercase().contains("wp"),
                wp = number(v(cWp)),
                gst = number(v(cGst)) ?: 18.0,
                minQty = number(v(cMin))?.toInt()?.coerceAtLeast(1) ?: 1,
                inStock = !(stock == "no" || stock == "n" || stock == "false"),
                notes = v(cNotes),
                group = v(cGroup),
                pack = v(cPack),
            )
        }
    }

    private fun parseSettings(csv: String): AppSettings {
        val map = mutableMapOf<String, String>()
        Csv.parse(csv).drop(1).forEach { r ->
            if (r.size >= 2 && r[0].isNotBlank()) map[r[0].trim()] = r[1].trim()
        }
        return AppSettings(map)
    }

    private fun number(s: String): Double? =
        s.replace(",", "").replace("₹", "").replace("%", "").trim().toDoubleOrNull()
}

/** Minimal RFC-4180 CSV reader (quotes, escaped quotes, newlines inside cells). */
object Csv {
    fun parse(text: String): List<List<String>> {
        val rows = mutableListOf<List<String>>()
        var row = mutableListOf<String>()
        val cell = StringBuilder()
        var quoted = false
        var i = 0
        while (i < text.length) {
            val c = text[i]
            if (quoted) {
                if (c == '"') {
                    if (i + 1 < text.length && text[i + 1] == '"') {
                        cell.append('"'); i++
                    } else quoted = false
                } else cell.append(c)
            } else when (c) {
                '"' -> quoted = true
                ',' -> { row.add(cell.toString()); cell.setLength(0) }
                '\r' -> {}
                '\n' -> {
                    row.add(cell.toString()); cell.setLength(0)
                    rows.add(row); row = mutableListOf()
                }
                else -> cell.append(c)
            }
            i++
        }
        if (cell.isNotEmpty() || row.isNotEmpty()) {
            row.add(cell.toString()); rows.add(row)
        }
        return rows
    }
}
