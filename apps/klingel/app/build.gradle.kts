plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "org.initiative.klingel"
    compileSdk = 36
    defaultConfig {
        applicationId = "org.initiative.klingel"
        minSdk = 26
        targetSdk = 36
        // Bei jeder Änderung erhöhen, sonst nimmt Android das Update nicht an.
        versionCode = 1
        versionName = "1"
    }
    buildTypes {
        release {
            vcsInfo { include = false }
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    testOptions { unitTests.isIncludeAndroidResources = true }
    // Sonst enthielte die App einen Block, den nur Google lesen kann.
    dependenciesInfo { includeInApk = false; includeInBundle = false }
    packaging { resources.excludes += setOf("META-INF/**", "kotlin/**", "**/*.kotlin_builtins", "DebugProbesKt.bin") }
}

kotlin { compilerOptions { jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17 } }

dependencies {
    // Web Push über die Google-Dienste des Telefons, ohne Googles SDK (Apache-2.0).
    implementation("org.unifiedpush.android:embedded-fcm-distributor:3.1.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.16")
}
