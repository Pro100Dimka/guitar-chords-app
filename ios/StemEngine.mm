#include <Python.h>
#include <onnxruntime/onnxruntime_cxx_api.h>
#include <mutex>
#include <algorithm>
#include <os/proc.h>
#include "StemEngine.h"
#if DEBUG
#include "StemCoreML.hpp"
#endif

extern "C" {
void *stems_new();
size_t stems_stride();
int32_t stems_capacity(int32_t, int32_t, int32_t, int32_t);
size_t stems_resample_16k(const float *, size_t, const float *, float *, size_t);
void stems_add_spectrum(const float *, float *);
size_t stems_render(void *, const float *, const float *, size_t, uint8_t, float *);
uint32_t stems_active(const void *);
void stems_free(void *);
size_t stem_features(int, const int16_t *, size_t, float *, size_t);
void *guitars_new();
void guitars_scan(void *, const float *, size_t);
size_t guitars_count(void *);
void guitars_axes(void *, float *);
void guitars_profiles(void *, const float *);
void guitars_masks(void *, const float *, size_t, float *);
void guitars_free(void *);
}

namespace {
struct Host {
    BOOL (^progress)(int);
    Ort::Session session{nullptr};
#if DEBUG
    std::unique_ptr<StemCoreML> accelerator;
#endif
};

int update(Host *host, int percent) { return host->progress(percent); }
void release(Host *host) {
#if DEBUG
    host->accelerator.reset();
#endif
    host->session = Ort::Session(nullptr);
}

// Only resource measurement is platform-specific. Policy lives in core.rs.
int capacity(int mode) {
    @autoreleasepool {
        NSProcessInfo *info = NSProcessInfo.processInfo;
        auto thermal = info.thermalState;
        bool limited = info.lowPowerModeEnabled || thermal >= NSProcessInfoThermalStateSerious;
        int pressure = limited ? 2 : (thermal == NSProcessInfoThermalStateNominal ? 0 : 1);
        return stems_capacity(mode, static_cast<int>(info.activeProcessorCount),
                              static_cast<int>(os_proc_available_memory() / (1024 * 1024)), pressure);
    }
}

int openBackend(Host *host, bool probe) {
    try {
        static Ort::Env env(ORT_LOGGING_LEVEL_WARNING, "FreeTune");
        Ort::SessionOptions options;
        int threads = capacity(0);
#if DEBUG
        if (probe) {
            NSBundle *bundle = NSBundle.mainBundle;
            NSString *front = [bundle pathForResource:@"ft-frontend" ofType:@"onnx"];
            NSString *body = [bundle pathForResource:@"ft-network" ofType:@"onnx"];
            NSString *pad = [bundle pathForResource:@"ft-padding" ofType:@"onnx"];
            if (front && body && pad) {
                try {
                    host->accelerator = std::make_unique<StemCoreML>(
                        env, threads, front.fileSystemRepresentation, body.fileSystemRepresentation,
                        pad.fileSystemRepresentation);
                    NSLog(@"FreeTune HTDemucs CoreML assigned nodes=%zu", host->accelerator->assigned);
                    return 2;
                } catch (const std::exception &e) {
                    NSLog(@"FreeTune CoreML setup failed, using CPU: %s", e.what());
                }
            }
        }
#endif
        options.SetIntraOpNumThreads(threads).SetInterOpNumThreads(1);
        if (capacity(3)) {
            options.EnableCpuMemArena().DisableMemPattern();
        } else {
            options.DisableCpuMemArena().EnableMemPattern();
        }
        bool spin = threads >= 4 && capacity(4);
        options.AddConfigEntry("session.intra_op.allow_spinning", spin ? "1" : "0");
        if (spin) options.AddConfigEntry("session.force_spinning_stop", "1");
        NSString *path = [NSBundle.mainBundle pathForResource:@"htdemucs" ofType:@"onnx"];
        if (!path) return 0;
        host->session = Ort::Session(env, path.fileSystemRepresentation, options);
        return 1;
    } catch (const std::exception &e) {
        NSLog(@"FreeTune model: %s", e.what());
        return 0;
    }
}

int openModel(Host *host) { return openBackend(host, true); }

int predict(Host *host, float *input, float *wave, float *spectrum) {
    try {
        constexpr int64_t n = 343980;
        const int64_t x[] = {1, 2, n}, y[] = {1, 6, 2, n}, z[] = {12, 2, 2049, 340};
        const char *inputs[] = {"mix"};
        const char *outputs[] = {"/Add_4_output_0", "/real_istft/Reshape_output_0"};
        auto mem = Ort::MemoryInfo::CreateCpu(OrtDeviceAllocator, OrtMemTypeDefault);
        auto source = Ort::Value::CreateTensor<float>(mem, input, 2*n, x, 3);
        Ort::Value result[] = {
            Ort::Value::CreateTensor<float>(mem, wave, 12*n, y, 4),
            Ort::Value::CreateTensor<float>(mem, spectrum, 24*2049*340, z, 4)
        };
#if DEBUG
        if (host->accelerator) {
            host->accelerator->run(source, result);
            return 1;
        }
#endif
        host->session.Run(Ort::RunOptions{nullptr}, inputs, &source, 1, outputs, result, 2);
        return 1;
    } catch (const std::exception &e) {
        NSLog(@"FreeTune inference: %s", e.what());
#if DEBUG
        // A single worker owns the accelerated session. Rebuild both pinned
        // outputs from the same input on CPU before returning this window.
        if (host->accelerator) {
            release(host);
            if (update(host, -1) && openBackend(host, false) && predict(host, input, wave, spectrum))
                return 2;
        }
#endif
        return 0;
    }
}

void reportFailure(NSString *stage, const char *reason) {
    NSURL *docs = [NSFileManager.defaultManager URLsForDirectory:NSDocumentDirectory
                                                      inDomains:NSUserDomainMask].firstObject;
    NSString *message = [NSString stringWithFormat:@"%@: %s", stage, reason ?: "unknown"];
    [message writeToURL:[docs URLByAppendingPathComponent:@"FreeTune-runtime.txt"]
             atomically:YES encoding:NSUTF8StringEncoding error:nil];
}

bool initialize() {
    PyConfig config;
    PyConfig_InitIsolatedConfig(&config);
    config.write_bytecode = 0;
    config.install_signal_handlers = 0;
    config.site_import = 0;
    NSString *home = [NSBundle.mainBundle.resourcePath stringByAppendingPathComponent:@"StemPython"];
    PyStatus status = PyConfig_SetBytesString(&config, &config.home, home.fileSystemRepresentation);
    if (!PyStatus_Exception(status))
        status = PyConfig_SetBytesString(&config, &config.executable,
                                         NSBundle.mainBundle.executablePath.fileSystemRepresentation);
    // Do not rely on the host executable's location or the build prefix of
    // Python.framework to discover the bundled standard library.
    NSString *lib = [home stringByAppendingPathComponent:@"lib/python3.13"];
    for (NSString *path in @[lib, [lib stringByAppendingPathComponent:@"lib-dynload"]]) {
        if (PyStatus_Exception(status)) break;
        wchar_t *wide = nullptr;
        status = PyConfig_SetBytesString(&config, &wide, path.fileSystemRepresentation);
        if (!PyStatus_Exception(status))
            status = PyWideStringList_Append(&config.module_search_paths, wide);
        PyMem_RawFree(wide);
    }
    config.module_search_paths_set = 1;
    if (!PyStatus_Exception(status)) status = Py_InitializeFromConfig(&config);
    if (PyStatus_Exception(status)) reportFailure(@"Python startup", status.err_msg);
    PyConfig_Clear(&config);
    if (PyStatus_Exception(status)) return false;
    PyEval_SaveThread();
    return true;
}
}

NSString *FTAnalyzeStems(NSString *folder, int rate, BOOL (^progress)(int)) {
    static std::mutex lock;
    std::lock_guard<std::mutex> guard(lock);
    if (!progress(-1)) return nil;
    static const bool ready = initialize();
    if (!ready) return nil;
    Host host{progress};
    auto gil = PyGILState_Ensure();
    PyObject *module = PyImport_ImportModule("ios_score");
    PyObject *table = PyDict_New();
    auto bind = [&](const char *key, auto fn) {
        PyObject *addr = PyLong_FromVoidPtr(reinterpret_cast<void *>(fn));
        if (addr && table) PyDict_SetItemString(table, key, addr);
        Py_XDECREF(addr);
    };
    bind("capacity", capacity);
    bind("open", openModel);
    bind("run", predict);
    bind("release", release);
    bind("update", update);
#define FT_BIND(fn) bind(#fn, fn)
    FT_BIND(stems_new); FT_BIND(stems_stride); FT_BIND(stems_add_spectrum);
    FT_BIND(stems_resample_16k);
    FT_BIND(stems_render); FT_BIND(stems_active); FT_BIND(stems_free);
    FT_BIND(stem_features); FT_BIND(guitars_new); FT_BIND(guitars_scan);
    FT_BIND(guitars_count); FT_BIND(guitars_axes); FT_BIND(guitars_profiles);
    FT_BIND(guitars_masks); FT_BIND(guitars_free);
#undef FT_BIND
    PyObject *result = module && table && !PyErr_Occurred()
        ? PyObject_CallMethod(module, "analyze", "siKO", folder.fileSystemRepresentation,
                              rate, (unsigned long long)(uintptr_t)&host, table) : nullptr;
    const char *json = result ? PyUnicode_AsUTF8(result) : nullptr;
    NSString *answer = json ? [NSString stringWithUTF8String:json] : nil;
    if (PyErr_Occurred()) {
        PyObject *exception = PyErr_GetRaisedException();
        PyObject *detail = exception ? PyObject_Str(exception) : nullptr;
        reportFailure(module ? @"Analysis" : @"Import ios_score",
                      detail ? PyUnicode_AsUTF8(detail) : nullptr);
        Py_XDECREF(detail);
        Py_XDECREF(exception);
        PyErr_Clear();
    }
    Py_XDECREF(result);
    Py_XDECREF(table);
    Py_XDECREF(module);
    PyGILState_Release(gil);
    return answer;
}
