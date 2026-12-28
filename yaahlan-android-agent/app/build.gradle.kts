plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}
android {
    namespace = "net.ibnalarabstore.yaahlanagent"
    compileSdk = 35
    defaultConfig {
        applicationId = "net.ibnalarabstore.yaahlanagent"
        minSdk = 26
        targetSdk = 35
        versionCode = 17
        versionName = "0.5.12"
    }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
    buildTypes {
        getByName("release") {
            // Preserve the installed app's signing identity for an in-place update.
            // This is an internal sideload release, not a Play Store publishing key.
            signingConfig = signingConfigs.getByName("debug")
            isMinifyEnabled = false
        }
    }
}
dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("cz.adaptech.tesseract4android:tesseract4android:4.9.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
