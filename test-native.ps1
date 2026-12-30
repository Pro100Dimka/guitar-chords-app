param(
    [Parameter(Mandatory = $true)][string]$KotlinLib,
    [string]$OutputDirectory = 'E:\CodexTemp\guitar-native-tests',
    [string]$RecorderSource = "$PSScriptRoot/android/app/src/main/java/com/freetune/PerformanceAudio.kt"
)
$ErrorActionPreference = 'Stop'
$KotlinLib = (Resolve-Path -LiteralPath $KotlinLib).Path
New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null
$OutputDirectory = (Resolve-Path -LiteralPath $OutputDirectory).Path
$previousTemp = $env:TEMP
$previousTmp = $env:TMP
try {
    $env:TEMP = $OutputDirectory
    $env:TMP = $OutputDirectory
    $skiaPlatform = Get-Content -LiteralPath "$PSScriptRoot/node_modules/@shopify/react-native-skia/android/src/main/java/com/shopify/reactnative/skia/PlatformContext.java" -Raw
    $dispatch = [regex]::Match($skiaPlatform, '(?ms)^    public void notifyTaskReady\(\) \{.*?^    \}').Value
    if (!$dispatch) { throw 'Skia main-thread dispatcher not found' }
    $dispatchProbe = Join-Path $OutputDirectory 'SkiaDispatchCheck.java'
    Set-Content -LiteralPath $dispatchProbe -Encoding ascii -Value @"
import java.util.ArrayDeque;
public class SkiaDispatchCheck {
    static class Looper {
        static final Looper main = new Looper();
        static Looper current = main;
        static Looper getMainLooper() { return main; }
        static Looper myLooper() { return current; }
    }
    static class Handler {
        final ArrayDeque<Runnable> tasks = new ArrayDeque<>();
        void post(Runnable task) { tasks.add(task); }
    }
    final Handler mainHandler = new Handler();
    boolean handlingTouch = true;
    int renders = 0;
    void notifyTaskReadyNative() {
        if (handlingTouch) throw new AssertionError("Rendering blocked the input callback");
        renders++;
    }
$dispatch
    public static void main(String[] args) {
        SkiaDispatchCheck probe = new SkiaDispatchCheck();
        probe.notifyTaskReady();
        if (probe.renders != 0 || probe.mainHandler.tasks.size() != 1) throw new AssertionError("Main-thread dispatch was not deferred");
        probe.handlingTouch = false;
        probe.mainHandler.tasks.remove().run();
        Looper.current = new Looper();
        probe.notifyTaskReady();
        if (probe.renders != 1 || probe.mainHandler.tasks.size() != 1) throw new AssertionError("Worker-thread dispatch changed");
        probe.mainHandler.tasks.remove().run();
        if (probe.renders != 2) throw new AssertionError("Queued draw was lost");
        System.out.println("Production Skia dispatcher defers rendering outside input callbacks and preserves worker dispatch.");
    }
}
"@
    & javac -d $OutputDirectory $dispatchProbe
    if ($LASTEXITCODE -ne 0) { throw 'Skia dispatcher check compilation failed' }
    & java -cp $OutputDirectory SkiaDispatchCheck
    if ($LASTEXITCODE -ne 0) { throw 'Skia dispatcher regression check failed' }
    $standardLibrary = @(Get-ChildItem -LiteralPath $KotlinLib -Filter 'kotlin-stdlib*.jar' | Where-Object { $_.Name -match '^kotlin-stdlib(?:-\d[^/]*)?\.jar$' -and $_.Name -notmatch '-(sources|javadoc)\.jar$' })[0].FullName
    $annotations = @(Get-ChildItem -LiteralPath $KotlinLib -Filter 'annotations-*.jar')[0].FullName
    if (!$standardLibrary -or !$annotations) { throw 'Kotlin runtime or annotations JAR not found' }
    $sources = @(Get-ChildItem -LiteralPath "$PSScriptRoot/__tests__/native" -Filter '*.kt' | ForEach-Object FullName)
    $fileAccess = Get-Content -LiteralPath "$PSScriptRoot/node_modules/react-native-file-access/android/src/main/java/com/alpha0010/fs/FileAccessModule.kt" -Raw
    $chunk = [regex]::Match($fileAccess, '(?ms)override fun readFileChunk\(.*?val data = openForReading\(path\)(\.use \{ inputStream ->.*?^        \})').Groups[1].Value
    if (!$chunk) { throw 'Production file chunk reader not found' }
    $chunkProbe = Join-Path $OutputDirectory 'ChunkProbe.kt'
    Set-Content -LiteralPath $chunkProbe -Encoding ascii -Value @"
fun readChunk(source: java.io.InputStream, offset: Double, length: Double): ByteArray = source$chunk
"@
    $sources += $chunkProbe
    $artifact = Join-Path $OutputDirectory 'native-check.jar'
    $recorder = Get-Content -LiteralPath $RecorderSource -Raw
    $start = $recorder.IndexOf('private class PolishedRecorder')
    if ($start -lt 0) { throw 'Production recorder class not found' }
    $recorderFile = Join-Path $OutputDirectory 'PolishedRecorder.kt'
    $reservationStart = $recorder.IndexOf('internal fun reserveRecordingFile(')
    if ($reservationStart -lt 0) { throw 'Production recording reservation not found' }
    Set-Content -LiteralPath $recorderFile -Encoding utf8 -Value ("package com.freetune`nimport android.media.*`nimport java.io.File`n" + $recorder.Substring($reservationStart, $start-$reservationStart) + $recorder.Substring($start))
    $filesStart = $recorder.IndexOf('    private fun localFile(')
    $filesEnd = $recorder.IndexOf('    @ReactMethod @Synchronized fun playTake(', $filesStart)
    $deleteIndex = $recorder.IndexOf('fun deleteTake(')
    $deleteStart = $recorder.LastIndexOf('    @ReactMethod', $deleteIndex)
    $deleteEnd = $recorder.IndexOf('    @ReactMethod @Synchronized fun playSuccess(', $deleteIndex)
    if (@($filesStart, $filesEnd, $deleteStart, $deleteEnd) | Where-Object { $_ -lt 0 }) { throw 'Production recording file methods not found' }
    $filesProbe = Join-Path $OutputDirectory 'RecordingStoreProbe.kt'
    Set-Content -LiteralPath $filesProbe -Encoding utf8 -Value ("package com.freetune`nimport android.media.*`nimport com.facebook.react.bridge.*`nimport java.io.File`nimport java.nio.ByteBuffer`nclass RecordingStoreProbe(val directory: File, assetsDir: File) {`nprivate val context = object { val assets = object { fun open(name: String) = File(assetsDir, name).inputStream() } }`nval processing=mutableSetOf<String>()`nval filesWorker=java.util.concurrent.Executors.newSingleThreadExecutor()`nval recordingFilesLock=Any()`nval activeRecordingFiles=mutableSetOf<String>()`nvar take: File?=null`nvar recorder: Any?=null`nfun stopPlayback() {}`n" + $recorder.Substring($filesStart, $filesEnd-$filesStart) + $recorder.Substring($deleteStart, $deleteEnd-$deleteStart) + "`n}")
    function Get-InstrumentMethod([string]$Source, [string]$Name) {
        $index = $Source.IndexOf("fun $Name(")
        if ($index -lt 0) { throw "Production instrument method missing: $Name" }
        $begin = $Source.LastIndexOf("`n", $index) + 1
        $opening = $Source.IndexOf('{', $index)
        $end = $opening + 1
        $depth = 1
        while ($depth -gt 0 -and $end -lt $Source.Length) {
            if ($Source[$end] -eq '{') { $depth++ }
            if ($Source[$end] -eq '}') { $depth-- }
            $end++
        }
        if ($depth -ne 0) { throw "Unclosed instrument method: $Name" }
        return $Source.Substring($begin, $end - $begin).Replace('@ReactMethod ', '')
    }
    $instrumentLimit = [regex]::Match($recorder, '(?m)^private const val PREPARED_GUITARS_LIMIT = \d+').Value
    if (!$instrumentLimit) { throw 'Production instrument cache limit missing' }
    $instrumentProbe = Join-Path $OutputDirectory 'InstrumentPlaybackProbe.kt'
    $instrumentMethods = @('onHostResume', 'onHostPause', 'onHostDestroy', 'invalidate', 'clearGuitars', 'stopPlayback', 'finishTakePlayback', 'playMetronomeBeat', 'stopMetronomeBeats', 'startGuitarClick', 'stopGuitarClick', 'guitarImpact', 'playDynamicGuitarString', 'playGuitarString', 'attackGuitarString', 'playRecordedMetronome', 'stopRecordedMetronome', 'stopDrumGroove', 'stopGuitarString', 'playPreparedGuitar', 'replenishGuitar', 'prepareFingering', 'scheduleScoreNotes', 'cancelScoreNotes', 'releaseScoreString') | ForEach-Object { Get-InstrumentMethod $recorder $_ }
    $instrumentMethods += @('setScoreSampleCount', 'trimGuitarCache', 'pauseScoreNotes') | ForEach-Object { Get-InstrumentMethod $recorder $_ }
    $instrumentMethods += @('startDrumGroove', 'startDrumGrooveAt', 'prepareDrumGroove', 'updateDrumGroove', 'handleMemoryPressure') | ForEach-Object { Get-InstrumentMethod $recorder $_ }
    $audioDir = Join-Path $PSScriptRoot 'android/app/src/main/java/com/freetune'
    $sources += @('BundledFlac.kt', 'DrumMix.kt', 'GuitarMix.kt') | ForEach-Object { Join-Path $audioDir $_ }
    $sample = Get-InstrumentMethod (Get-Content -LiteralPath (Join-Path $audioDir 'InstrumentMixer.kt') -Raw) 'instrumentSample'
    $instrumentImports = "import com.freetune.BundledFlac`nimport com.freetune.instrumentWave`nimport com.freetune.GuitarRender`nimport kotlin.math.roundToInt`nimport com.facebook.react.modules.core.DeviceEventManagerModule`n"
    $recordedMetronomePredicate = [regex]::Match($recorder, '(?m)^    private fun isRecordedMetronome[^\r\n]+\r?\n[^\r\n]+').Value
    if (!$recordedMetronomePredicate) { throw 'Production recorded metronome predicate missing' }
    Set-Content -LiteralPath $instrumentProbe -Encoding utf8 -Value ($instrumentImports + "import java.nio.ByteBuffer`nimport java.nio.ByteOrder`nimport android.os.Build`nimport com.facebook.react.bridge.Promise`nimport com.facebook.react.bridge.ReadableArray`nimport com.freetune.GuitarScoreNote`nimport com.freetune.GUITAR_STRING_VOLUME`nimport java.util.concurrent.RejectedExecutionException`nimport InstrumentTrack as AudioTrack`nimport InstrumentTrack as MediaPlayer`nimport InstrumentTrack as GuitarVoice`n$instrumentLimit`n$sample`nclass PerformanceAudio(context: InstrumentContext) : InstrumentModule(context) {`n$recordedMetronomePredicate`n" + ($instrumentMethods -join "`n") + "`n}")
    $recognition = Get-Content -LiteralPath "$PSScriptRoot/android/app/src/main/java/com/freetune/SongRecognitionModule.kt" -Raw
    $sessionStart = $recognition.IndexOf('internal class RecognitionSession')
    if ($sessionStart -lt 0) { throw 'Recognition session class not found' }
    Set-Content -LiteralPath (Join-Path $OutputDirectory 'RecognitionSession.kt') -Encoding utf8 -Value ("package com.freetune`nimport java.util.concurrent.*`nimport java.util.concurrent.atomic.*`nimport android.os.CancellationSignal`nimport java.io.Closeable`n" + $recognition.Substring($sessionStart))
    $separator = [IO.Path]::PathSeparator
    & java -cp "$KotlinLib/*" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -classpath "$standardLibrary$separator$annotations" -d $artifact @sources (Join-Path $OutputDirectory 'RecognitionSession.kt') $filesProbe $instrumentProbe $recorderFile "$PSScriptRoot/android/app/src/main/java/com/freetune/GuitarMixer.kt" "$PSScriptRoot/android/app/src/main/java/com/freetune/MicrophoneStreamModule.kt" "$PSScriptRoot/android/app/src/main/java/com/freetune/RecordingPolish.kt" "$PSScriptRoot/android/app/src/main/java/com/freetune/ChordPcmStream.kt"
    if ($LASTEXITCODE -ne 0) { throw 'Kotlin compilation failed' }
    & java -cp "$artifact$separator$standardLibrary" ChunkCheckKt
    if ($LASTEXITCODE -ne 0) { throw 'Android file chunk checks failed' }
    & java -cp "$artifact$separator$standardLibrary" CheckKt "$PSScriptRoot/assets/notebooks" $OutputDirectory
    if ($LASTEXITCODE -ne 0) { throw 'Native regression checks failed' }
    & java -cp "$artifact$separator$standardLibrary" InstrumentPlaybackCheckKt "$PSScriptRoot/assets"
    if ($LASTEXITCODE -ne 0) { throw 'Native instrument regression checks failed' }
    & java -cp "$artifact$separator$standardLibrary" ChordPcmStreamCheckKt
    if ($LASTEXITCODE -ne 0) { throw 'Android PCM resampling checks failed' }
} finally {
    $env:TEMP = $previousTemp
    $env:TMP = $previousTmp
}
