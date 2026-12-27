import java.io.FileInputStream
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val productionKeystorePath = providers.environmentVariable("YAAHLAN_PRODUCTION_KEYSTORE").orNull
val productionStorePassword = providers.environmentVariable("YAAHLAN_PRODUCTION_STORE_PASSWORD").orNull
val productionKeyAlias = providers.environmentVariable("YAAHLAN_PRODUCTION_KEY_ALIAS").orNull
val productionKeyPassword = providers.environmentVariable("YAAHLAN_PRODUCTION_KEY_PASSWORD").orNull
val expectedProductionCertificateSha256 =
    "46:62:0E:F1:4E:37:86:FD:0C:94:4E:BA:D8:41:2D:7D:1F:45:EB:04:AB:4E:71:03:30:D4:BA:2E:9C:B4:DB:9E"

fun verifyOfficialProductionSigning() {
    val path = productionKeystorePath?.takeIf { it.isNotBlank() }
        ?: throw GradleException("Missing YAAHLAN_PRODUCTION_KEYSTORE; refusing to build a release.")
    val storePassword = productionStorePassword?.takeIf { it.isNotBlank() }
        ?: throw GradleException("Missing YAAHLAN_PRODUCTION_STORE_PASSWORD; refusing to build a release.")
    val alias = productionKeyAlias?.takeIf { it.isNotBlank() }
        ?: throw GradleException("Missing YAAHLAN_PRODUCTION_KEY_ALIAS; refusing to build a release.")
    val keyPassword = productionKeyPassword?.takeIf { it.isNotBlank() }
        ?: throw GradleException("Missing YAAHLAN_PRODUCTION_KEY_PASSWORD; refusing to build a release.")
    val keyStoreFile = project.file(path)
    if (!keyStoreFile.isFile) throw GradleException("Production keystore file not found; refusing to build a release.")

    val keyStore = KeyStore.getInstance("JKS")
    FileInputStream(keyStoreFile).use { stream -> keyStore.load(stream, storePassword.toCharArray()) }
    if (!keyStore.containsAlias(alias)) throw GradleException("Official production signing alias is missing; refusing to build a release.")
    val privateKey = keyStore.getKey(alias, keyPassword.toCharArray())
    if (privateKey !is PrivateKey) {
        throw GradleException("Official production private key is unavailable; refusing to build a release.")
    }
    val certificate = keyStore.getCertificate(alias)
        ?: throw GradleException("Official production certificate is missing; refusing to build a release.")
    val actualFingerprint = MessageDigest.getInstance("SHA-256")
        .digest(certificate.encoded)
        .joinToString(":") { byte -> "%02X".format(byte.toInt() and 0xFF) }
    if (!actualFingerprint.equals(expectedProductionCertificateSha256, ignoreCase = true)) {
        throw GradleException("Production signing certificate fingerprint mismatch. Release build blocked.")
    }
}

val verifyProductionSigning = tasks.register("verifyProductionSigning") {
    group = "verification"
    description = "Blocks release builds unless the official Yaahlan production certificate matches its pinned SHA-256 fingerprint."
    doLast { verifyOfficialProductionSigning() }
}

tasks.configureEach {
    if (name in setOf(
            "validateSigningRelease",
            "packageRelease",
            "assembleRelease",
            "bundleRelease",
            "packageBundleRelease",
            "signReleaseBundle"
        )
    ) {
        // Keep the explicit dependency for task-graph visibility, and verify
        // again inside each release entry/output task so excluding the
        // verification task cannot bypass the certificate check.
        dependsOn(verifyProductionSigning)
        doFirst { verifyOfficialProductionSigning() }
    }
}

android {
    namespace = "net.ibnalarabstore.yaahlanagent"
    compileSdk = 35
    signingConfigs {
        create("production") {
            if (!productionKeystorePath.isNullOrBlank()) storeFile = project.file(productionKeystorePath)
            if (!productionStorePassword.isNullOrBlank()) storePassword = productionStorePassword
            if (!productionKeyAlias.isNullOrBlank()) keyAlias = productionKeyAlias
            if (!productionKeyPassword.isNullOrBlank()) keyPassword = productionKeyPassword
            storeType = "JKS"
        }
    }
    defaultConfig {
        applicationId = "net.ibnalarabstore.yaahlanagent"
        minSdk = 26
        targetSdk = 35
        ndk { abiFilters += setOf("arm64-v8a", "armeabi-v7a") }
        versionCode = 25
        versionName = "0.5.20"
    }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
    buildTypes {
        getByName("release") {
            signingConfig = signingConfigs.getByName("production")
            isMinifyEnabled = false
        }
    }
}
dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.mlkit:text-recognition:16.0.1")
    implementation("cz.adaptech.tesseract4android:tesseract4android:4.9.0")
    testImplementation("junit:junit:4.13.2")
}
