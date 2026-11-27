# Keep Capacitor plugin bridges and webview interfaces
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

-keep class com.getcapacitor.** { *; }
-keep interface com.getcapacitor.** { *; }
-keep class * extends com.getcapacitor.Plugin { *; }

# Keep app classes & Google Sign-In plugins
-keep class org.mdmi.devotionals.** { *; }
-keep class com.codetrixstudio.capacitor.GoogleAuth.** { *; }

# Keep Google Play Services Auth & Sign-In classes for R8 release builds (prevents status 10 / missing ID token)
-keep class com.google.android.gms.auth.** { *; }
-keep interface com.google.android.gms.auth.** { *; }
-keep class com.google.android.gms.common.api.** { *; }
-keep class com.google.android.gms.tasks.** { *; }

# Keep Firebase messaging, installation & notifications
-keep class com.google.firebase.** { *; }
-keep interface com.google.firebase.** { *; }
-keep class com.capacitorjs.plugins.** { *; }
-keep class com.capacitorjs.plugins.pushnotifications.** { *; }
-keep class com.capacitorjs.plugins.localnotifications.** { *; }

# Ignore warnings for optional/unreferenced transitive classes (e.g. Kotlin KTX extensions)
-dontwarn com.google.firebase.**
-dontwarn com.google.android.gms.**
-dontwarn com.capacitorjs.**
-dontwarn com.getcapacitor.**
-dontwarn org.apache.cordova.**

# Preserve line numbers and source files for clean Play Console stack traces
-keepattributes SourceFile,LineNumberTable,*Annotation*,Signature,InnerClasses,EnclosingMethod
-renamesourcefileattribute SourceFile
-printmapping mapping.txt
