import java.net.URL
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val officialSigningAlias = "ibnalarabstore-yaahlan-production"
val officialSigningSha256 = "46:62:0E:F1:4E:37:86:FD:0C:94:4E:BA:D8:41:2D:7D:1F:45:EB:04:AB:4E:71:03:30:D4:BA:2E:9C:B4:DB:9E"

val releaseStoreFile = providers.environmentVariable("YAAHLAN_PRODUCTION_KEYSTORE").orNull?.trim()?.takeIf { it.isNotEmpty() }
val releaseStorePassword = providers.environmentVariable("YAAHLAN_PRODUCTION_STORE_PASSWORD").orNull
val releaseKeyAlias = providers.environmentVariable("YAAHLAN_PRODUCTION_KEY_ALIAS").orNull?.trim()?.takeIf { it.isNotEmpty() }
    ?: officialSigningAlias
val releaseKeyPassword = providers.environmentVariable("YAAHLAN_PRODUCTION_KEY_PASSWORD").orNull

val hasReleaseSigning = !releaseStoreFile.isNullOrBlank() &&
    !releaseStorePassword.isNullOrBlank() &&
    !releaseKeyPassword.isNullOrBlank() &&
    releaseKeyAlias == officialSigningAlias

android {
    namespace = "net.ibnalarabstore.yaahlanagent"
    compileSdk = 35

    defaultConfig {
        applicationId = "net.ibnalarabstore.yaahlanagent"
        minSdk = 26
        targetSdk = 35
        ndk { abiFilters += setOf("arm64-v8a", "armeabi-v7a") }
        versionCode = 24
        versionName = "0.5.19"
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
            keyAlias = officialSigningAlias
            keyPassword = requireNotNull(releaseKeyPassword)
        }
    }

    // Every installable variant (including local debug/development APKs) uses
    // the exact same original production signing identity. No debug-key fallback.
    buildTypes {
        getByName("debug") {
            signingConfig = if (hasReleaseSigning) signingConfigs.getByName("production") else null
        }
        getByName("release") {
            signingConfig = if (hasReleaseSigning) signingConfigs.getByName("production") else null
            isMinifyEnabled = false
        }
    }
}

// Fail closed for every APK/AAB packaging route. Verify both the actual private
// key and the certificate fingerprint before Gradle is allowed to package.
val verifyOriginalAppSigning = tasks.register("verifyOriginalAppSigning") {
    doLast {
        // Gradle may include packaging-related variant tasks in the dependency graph
        // of lint/unit-test runs. Enforce the production key only when the user
        // explicitly requested an installable APK/AAB or the aggregate build.
        val requestedPackagingTask = gradle.startParameter.taskNames.any { requested ->
            requested.substringAfterLast(':') in setOf(
                "assembleDebug", "assembleRelease", "bundleDebug", "bundleRelease", "build"
            )
        }
        if (!requestedPackagingTask) {
            logger.lifecycle("Skipping production signing verification: no APK/AAB packaging task was requested.")
            return@doLast
        }

        val missing = buildList {
            if (releaseStoreFile.isNullOrBlank()) add("YAAHLAN_PRODUCTION_KEYSTORE")
            if (releaseStorePassword.isNullOrBlank()) add("YAAHLAN_PRODUCTION_STORE_PASSWORD")
            if (releaseKeyPassword.isNullOrBlank()) add("YAAHLAN_PRODUCTION_KEY_PASSWORD")
            if (releaseKeyAlias != officialSigningAlias) add("YAAHLAN_PRODUCTION_KEY_ALIAS (must equal $officialSigningAlias)")
        }
        check(missing.isEmpty()) {
            "APK/AAB packaging blocked. Original IbnAlArabStore signing material is missing or misconfigured: ${missing.joinToString()}"
        }

        val keystore = file(requireNotNull(releaseStoreFile))
        check(keystore.isFile) {
            "APK/AAB packaging blocked. Original production keystore file was not found."
        }

        val storePasswordChars = requireNotNull(releaseStorePassword).toCharArray()
        val keyPasswordChars = requireNotNull(releaseKeyPassword).toCharArray()
        try {
            val keyStore = KeyStore.getInstance("JKS")
            keystore.inputStream().use { keyStore.load(it, storePasswordChars) }

            val certificate = keyStore.getCertificate(officialSigningAlias)
                ?: error("The original signing alias is missing from the keystore.")
            val actualFingerprint = MessageDigest.getInstance("SHA-256")
                .digest(certificate.encoded)
                .joinToString(":") { "%02X".format(it) }

            check(actualFingerprint.equals(officialSigningSha256, ignoreCase = true)) {
                "APK/AAB packaging blocked. The signing certificate does not match the original app identity. Expected SHA-256: $officialSigningSha256; actual: $actualFingerprint"
            }

            val privateKey = keyStore.getKey(officialSigningAlias, keyPasswordChars)
            check(privateKey is PrivateKey) {
                "APK/AAB packaging blocked. The original private signing key is unavailable or the key password is incorrect."
            }
        } finally {
            storePasswordChars.fill(0.toChar())
            keyPasswordChars.fill(0.toChar())
        }
    }
}

tasks.configureEach {
    // Only top-level APK/AAB assembly tasks require the production key.
    // Do not match Android resource tasks such as packageDebugResources:
    // unit tests depend on those and must run without signing secrets.
    val isInstallablePackageTask =
        (name.startsWith("assemble") || name.startsWith("bundle")) &&
            (name.contains("Debug") || name.contains("Release"))
    if (isInstallablePackageTask) {
        dependsOn(verifyOriginalAppSigning)
    }
}

// Package the official Tesseract Arabic LSTM model as an app asset.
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
        val description = "تطبيق داخلي مملوك حصرياً لإدارة متجر ابن العرب ستور. المالك ومدير العمل المخوّل: $ownerName؛ البريد الإلكتروني: $ownerEmail؛ الهاتف: $ownerPhone؛ العلامة: $ownerBrand. يحتاج اتصالاً بالإنترنت عبر HTTPS للوصول إلى طابور المتجر وإرسال نتائج الطلبات، ويستخدم حالة الشبكة للتحقق من الاتصال. قد يطلب Android إذن الإشعارات وخدمة تسهيلات الاستخدام؛ تقرأ عناصر الشاشة داخل ياهلا فقط، وخارج ياهلا تراقب اسم الحزمة الأمامية. أثناء جلسة تسجيل تدريب صريحة بموافقة المستخدم، تقرأ بنية مشغّل Android فقط لتعلم التنقل والتمرير، وتحفظ بصمات وقيماً مجزأة لنصوص عناصر المشغّل القابلة للنقر، دون حفظ أسماء التطبيقات الأخرى أو محتواها الخام؛ وقد تسجل فقط تسمية زر عام من قائمة السماح مثل التطبيقات/Apps وعلامة Yaahlan المستهدفة عند توثيق نقرة أيقونته. لا تقرأ محتوى التطبيقات الأخرى أو الرسائل أو المكالمات أو جهات الاتصال أو الموقع أو الميكروفون أو الكاميرا. عند العودة من الشاشة الرئيسية للعثور على Yaahlan، يبحث فقط عن اسم أيقونته المطابق دون قراءة محتوى التطبيقات الأخرى. تسجيل الشاشة يتطلب موافقة MediaProjection منفصلة. تشغيل الخلفية وقيود البطارية وبيانات الخلفية تخضع لإعدادات Android وموافقة المستخدم. غير مخصص للتنزيل أو التثبيت أو إعادة التوزيع العام."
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
            val existingHash = MessageDigest.getInstance("SHA-256")
                .digest(target.readBytes()).joinToString("") { "%02x".format(it) }
            if (existingHash == "e3206d3dc87fd50c24a0fb9f01838615911d25168f4e64415244b67d2bb3e729") return@doLast
            target.delete()
        }
        target.parentFile.mkdirs()
        val temporary = target.resolveSibling(target.name + ".part")
        try {
            val connection = URL(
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
            val actualHash = MessageDigest.getInstance("SHA-256")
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
