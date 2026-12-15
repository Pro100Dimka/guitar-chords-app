# Add project specific ProGuard rules here.
# By default, the flags in this file are appended to flags specified
# in /usr/local/Cellar/android-sdk/24.3.3/tools/proguard/proguard-android.txt
# You can edit the include path and order by changing the proguardFiles
# directive in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# Add any project specific keep options here:

# The restoration factory recognizes screen fragments by their package name.
-keepnames class com.swmansion.rnscreens.** extends androidx.fragment.app.Fragment

# JNI uses direct tensor memory after createTensor returns. R8 otherwise
# strips OnnxTensor.buffer, allowing GC to unmap it during session.run.
-keep class ai.onnxruntime.** { *; }
