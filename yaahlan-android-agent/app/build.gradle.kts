plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val releaseStoreFile = providers.environmentVariable("YAAHLAN_PRODUCTION_KEYSTORE").orNull
val releaseStorePassword = providers.environmentVariable("YAAHLAN_PRODUCTION_STORE_PASSWORD").orNull
val releaseKeyAlias = providers.environmentVariable("YAAHLAN_PRODUCTION_KEY_ALIAS").orNull
val releaseKeyPassword = providers.environmentVariable("YAAHLAN_PRODUCTION_KEY_PASSWORD").orNull

val releaseSigningValues = listOf(
    releaseStoreFile,
    releaseStorePassword,
    releaseKeyAlias,
    releaseKeyPassword
)
val hasReleaseSigning = releaseSigningValues.all { !it.isNullOrBlank() }

android {
    namespace = "net.ibnalarabstore.yaahlanagent"
    compileSdk = 35

    defaultConfig {
        applicationId = "net.ibnalarabstore.yaahlanagent"
        minSdk = 26
        targetSdk = 35
        ndk { abiFilters += setOf("arm64-v8a", "armeabi-v7a") }
        versionCode = 22
        versionName = "0.5.17"
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }

    if (hasReleaseSigning) {
        signingConfigs.create("production") {
            storeFile = file(requireNotNull(releaseStoreFile))
            storePassword = requireNotNull(releaseStorePassword)
            keyAlias = requireNotNull(releaseKeyAlias)
            keyPassword = requireNotNull(releaseKeyPassword)
        }
    }

    buildTypes {
        getByName("release") {
            // Never silently sign a release APK with Android's public debug key.
            // The dedicated private keystore and passwords are supplied outside Git.
            signingConfig = if (hasReleaseSigning) {
                signingConfigs.getByName("production")
            } else {
                null
            }
            isMinifyEnabled = false
        }
    }
}

// Fail closed for release APK/AAB packaging if the dedicated signing material is absent.
val verifyReleaseSigning = tasks.register("verifyReleaseSigning") {
    doLast {
        val missing = listOf(
            "YAAHLAN_PRODUCTION_KEYSTORE" to releaseStoreFile,
            "YAAHLAN_PRODUCTION_STORE_PASSWORD" to releaseStorePassword,
            "YAAHLAN_PRODUCTION_KEY_ALIAS" to releaseKeyAlias,
            "YAAHLAN_PRODUCTION_KEY_PASSWORD" to releaseKeyPassword
        ).filter { it.second.isNullOrBlank() }.map { it.first }

        check(missing.isEmpty()) {
            "Release signing is not configured. Missing environment variables: ${missing.joinToString()}"
        }
        check(file(requireNotNull(releaseStoreFile)).isFile) {
            "The keystore file configured by YAAHLAN_PRODUCTION_KEYSTORE does not exist."
        }
    }
}

tasks.configureEach {
    if (
        name.contains("Release") &&
        (name.startsWith("assemble") || name.startsWith("bundle") || name.startsWith("package"))
    ) {
        dependsOn(verifyReleaseSigning)
    }
}

// Package the official Tesseract Arabic LSTM model as an app asset.
 // The model is fetched at build time, pinned by SHA-256, and copied to the app's
 // private tessdata directory on first OCR use. No model download occurs on the phone.
val generatedArabicAssets = layout.buildDirectory.dir("generated/arabicOcrAssets")
android.sourceSets.getByName("main").assets.srcDir(generatedArabicAssets)

 // Owner contact details are injected only in the private local release build.
 // Never commit the values or place them in the public source repository.
val generatedPrivateOwnerAssets = layout.buildDirectory.dir("generated/privateOwnerAssets")
val generatedPrivateOwnerResources = layout.buildDirectory.dir("generated/privateOwnerResources")
android.sourceSets.getByName("main").assets.srcDir(generatedPrivateOwnerAssets)
android.sourceSets.getByName("main").res.srcDir(generatedPrivateOwnerResources)

val generatePrivateOwnerDetails = tasks.register("generatePrivateOwnerDetails") {
    val ownerAsset = generatedPrivateOwnerAssets.map { it.file("owner_contact_private.txt") }
    val ownerResource = generatedPrivateOwnerResources.map { it.file("values/private_owner.xml") }
    outputs.files(ownerAsset, ownerResource)
    outputs.upToDateWhen { false }
    doLast {
        fun privateValue(key: String, fallback: String): String =
            project.providers.environmentVariable(key).orNull?.trim()?.takeIf { it.isNotEmpty() } ?: fallback
        fun xmlEscape(value: String): String = value
            .replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace("\\", "\\\\").replace("\"", "\\\"").replace("'", "\\'")
        val ownerName = privateValue("YAAHLAN_OWNER_NAME", "غير مضمّن في نسخة المصدر العامة")
        val ownerEmail = privateValue("YAAHLAN_OWNER_EMAIL", "غير مضمّن في نسخة المصدر العامة")
        val ownerPhone = privateValue("YAAHLAN_OWNER_PHONE", "غير مضمّن في نسخة المصدر العامة")
        val ownerBrand = privateValue("YAAHLAN_OWNER_BRAND", "IBN-ALARAB — وكيل شحن")
        val assetTarget = ownerAsset.get().asFile
        assetTarget.parentFile.mkdirs()
        val details = """
بيانات المالك ومدير العمل المخوّل — نسخة توزيع خاصة
الاسم: $ownerName
البريد الإلكتروني: $ownerEmail
الهاتف: $ownerPhone
العلامة التشغيلية: $ownerBrand
""".trimIndent()
        assetTarget.writeText(details, Charsets.UTF_8)

        val resourceTarget = ownerResource.get().asFile
        resourceTarget.parentFile.mkdirs()
        val description = "تطبيق داخلي مملوك حصرياً لإدارة متجر ابن العرب ستور. المالك ومدير العمل المخوّل: $ownerName؛ البريد الإلكتروني: $ownerEmail؛ الهاتف: $ownerPhone؛ العلامة: $ownerBrand. غير مخصص للتنزيل أو التثبيت أو إعادة التوزيع العام."
        resourceTarget.writeText(
            """<resources><string name="app_description_private">${xmlEscape(description)}</string></resources>""",
            Charsets.UTF_8
        )
    }
}

val downloadArabicOcrModel = tasks.register("downloadArabicOcrModel") {
    val modelFile = generatedArabicAssets.map { it.file("tessdata/ara.traineddata") }
    outputs.file(modelFile)
    outputs.upToDateWhen { false }
    doLast {
        val target = modelFile.get().asFile
        if (target.isFile && target.length() > 1_000_000L) {
            val existingHash = java.security.MessageDigest.getInstance("SHA-256")
                .digest(target.readBytes()).joinToString("") { "%02x".format(it) }
            if (existingHash == "e3206d3dc87fd50c24a0fb9f01838615911d25168f4e64415244b67d2bb3e729") return@doLast
            target.delete()
        }
        target.parentFile.mkdirs()
        val temporary = target.resolveSibling(target.name + ".part")
        try {
            val connection = java.net.URL(
                "https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/main/ara.traineddata"
            ).openConnection().apply {
                connectTimeout = 20_000
                readTimeout = 90_000
                setRequestProperty("User-Agent", "Yaahlan-Android-Build")
            }
            connection.getInputStream().use { input ->
                temporary.outputStream().buffered().use { output -> input.copyTo(output) }
            }
            check(temporary.isFile && temporary.length() > 1_000_000L) {
                "Downloaded Arabic Tesseract model is missing or truncated."
            }
            val actualHash = java.security.MessageDigest.getInstance("SHA-256")
                .digest(temporary.readBytes()).joinToString("") { "%02x".format(it) }
            check(actualHash == "e3206d3dc87fd50c24a0fb9f01838615911d25168f4e64415244b67d2bb3e729") {
                "Arabic Tesseract model SHA-256 verification failed."
            }
            check(temporary.renameTo(target)) { "Could not install verified Arabic OCR model." }
        } catch (error: Exception) {
            temporary.delete()
            throw GradleException(
                "Arabic OCR model preparation failed. The Android build must not package an incomplete OCR engine.",
                error
            )
        }
    }
}

tasks.named("preBuild").configure { dependsOn(downloadArabicOcrModel, generatePrivateOwnerDetails) }

dependencies {
    testImplementation("junit:junit:4.13.2")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("cz.adaptech.tesseract4android:tesseract4android:4.9.0")
}
