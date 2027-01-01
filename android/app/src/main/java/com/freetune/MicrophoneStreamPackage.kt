// android/app/src/main/java/com/freetune/MicrophoneStreamPackage.kt
package com.freetune

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class MicrophoneStreamPackage : ReactPackage {

    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
        return listOf(MicrophoneStreamModule(reactContext), PerformanceAudio(reactContext), InstrumentMixer(reactContext),
            SongRecognitionModule(reactContext), OfflineChordAnalysisModule(reactContext), ScreenOrientation(reactContext), ModalUpload(reactContext),
            FreeTuneReview(reactContext))
    }

    override fun createViewManagers(
        reactContext: ReactApplicationContext
    ): List<ViewManager<*, *>> {
        return emptyList()
    }
}
