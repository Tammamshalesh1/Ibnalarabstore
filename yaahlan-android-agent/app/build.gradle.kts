import java.io.FileInputStream
import java.security.KeyStore
import java.security.MessageDigest

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val productionKeystorePath = System.getenv("YAAHLAN_PRODUCTION_KEYSTORE")
val productionStorePassword = System.getenv("YAAHLAN_PRODUCTION_STORE_PASSWORD")
val productionKeyAlias = System.getenv("YAAHLAN_PRODUCTION_KEY_ALIAS")
val productionKeyPassword = System.getenv("YAAHLAN_PRODUCTION_KEY_PASSWORD")
val expectedProductionAlias = "ibnalarabstore-yaahlan-production"
val expectedProductionFingerprint =
    "46:62:0E:F1:4E:37:86:FD:0C:94:4E:BA:D8:41:2D:7D:1F:45:EB:04:AB:4E:71:03:30:D4:BA:2E:9C:B4:DB:9E"
val hasProductionSigning = listOf(
    productionKeystorePath,
    productionStorePassword,
    productionKeyAlias,
    productionKeyPassword
).all { !it.isNullOrBlank() }

val verifyProductionReleaseSigning by tasks.registering {
    doLast {
        check(hasProductionSigning) {
            "Production release signing variables are missing; refusing to create a release APK."
        }
        check(productionKeyAlias == expectedProductionAlias) {
            "Unexpected production signing alias; refusing to create a release APK."
        }
        val keystoreFile = file(productionKeystorePath!!)
        check(keystoreFile.isFile) {
            "Production keystore file is missing; refusing to create a release APK."
        }
        val keyStore = KeyStore.getInstance("JKS")
        FileInputStream(keystoreFile).use {
            keyStore.load(it, productionStorePassword!!.toCharArray())
        }
        val certificate = keyStore.getCertificate(expectedProductionAlias)
            ?: error("Official production certificate alias is missing.")
        val fingerprint = MessageDigest.getInstance("SHA-256")
            .digest(certificate.encoded)
            .joinToString(":") { byte -> "%02X".format(byte) }
        check(fingerprint.equals(expectedProductionFingerprint, ignoreCase = true)) {
            "Production certificate fingerprint mismatch; refusing to create a release APK."
        }
    }
}

tasks.configureEach {
    if (name.startsWith("assembleRelease") ||
        name.startsWith("bundleRelease") ||
        name.startsWith("packageRelease")
    ) {
        dependsOn(verifyProductionReleaseSigning)
    }
}

android {
    namespace = "net.ibnalarabstore.yaahlanagent"
    compileSdk = 35
    defaultConfig {
        applicationId = "net.ibnalarabstore.yaahlanagent"
        minSdk = 26
        targetSdk = 35
        ndk { abiFilters += setOf("arm64-v8a", "armeabi-v7a") }
        versionCode = 30
        versionName = "0.5.25"
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    signingConfigs {
        create("production") {
            if (hasProductionSigning) {
                storeFile = file(productionKeystorePath!!)
                storePassword = productionStorePassword
                keyAlias = productionKeyAlias
                keyPassword = productionKeyPassword
            }
        }
    }
    buildTypes {
        getByName("debug") {
            applicationIdSuffix = ".fieldtest"
        }
        getByName("release") {
            signingConfig = if (hasProductionSigning) {
                signingConfigs.getByName("production")
            } else {
                null
            }
            isMinifyEnabled = false
        }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("com.google.mlkit:text-recognition:16.0.1")
    implementation("cz.adaptech.tesseract4android:tesseract4android:4.9.0")
    testImplementation("junit:junit:4.13.2")
}
