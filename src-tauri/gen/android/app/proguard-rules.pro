# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod

# Keep all ChibaReader Android classes, Tauri plugin commands, InvokeArgs, and services.
-keep class dev.chibareader.app.** { *; }
-keep class dev.chibareader.app.ChibaAndroidPlugin { *; }

# Keep WebView @JavascriptInterface bridge methods.
-keepclassmembers class dev.chibareader.app.MainActivity$ChibaWebBridge {
    @android.webkit.JavascriptInterface <methods>;
    public *;
}
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# Keep Tauri plugin classes, commands, callbacks, and Jackson-deserialized args.
-keep @app.tauri.annotation.TauriPlugin class * { *; }
-keep @app.tauri.annotation.InvokeArg class * { *; }
-keepclassmembers class * {
    @app.tauri.annotation.Command <methods>;
    @app.tauri.annotation.ActivityCallback <methods>;
    @app.tauri.annotation.PermissionCallback <methods>;
}