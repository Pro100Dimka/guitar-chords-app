#pragma once

// Debug-only full HTDemucs backend. The caller supplies the same pinned PCM
// and output buffers as the CPU session. No half-precision model conversion.
#include <stdexcept>

struct StemCoreML {
    Ort::Session frontend, network, padding;
    size_t assigned = 0;

    static Ort::Session open(Ort::Env &env, const char *path, int threads, bool coreML) {
        Ort::SessionOptions options;
        options.SetIntraOpNumThreads(threads).SetInterOpNumThreads(1);
        options.AddConfigEntry("session.intra_op.allow_spinning", "0");
        if (coreML) {
            // Keep CPU-specific ORT fusions out of the portable attention graph.
            options.SetGraphOptimizationLevel(ORT_DISABLE_ALL);
            options.AddConfigEntry("session.record_ep_graph_assignment_info", "1");
            options.AppendExecutionProvider("CoreML", {
                {"ModelFormat", "MLProgram"}, {"MLComputeUnits", "ALL"},
                {"RequireStaticInputShapes", "1"}
            });
        }
        return Ort::Session(env, path, options);
    }

    StemCoreML(Ort::Env &env, int threads, const char *inputPath,
               const char *networkPath, const char *paddingPath)
        : frontend(open(env, inputPath, threads, false)),
          network(open(env, networkPath, threads, true)),
          padding(open(env, paddingPath, threads, false)) {
        for (const auto &part : network.GetEpGraphAssignmentInfo()) {
            if (part.GetEpName() == "CoreMLExecutionProvider")
                assigned += part.GetNodes().size();
        }
        if (!assigned) throw std::runtime_error("No HTDemucs operations assigned to Core ML");
    }

    void run(Ort::Value &source, Ort::Value *result) {
        const char *inputs[] = {"mix", "/Reshape_2_output_0"};
        const char *outputs[] = {"/Add_4_output_0", "raw_spectrum", "/real_istft/Reshape_output_0"};
        Ort::RunOptions options{nullptr};
        auto stft = frontend.Run(options, inputs, &source, 1, inputs+1, 1);
        Ort::Value in[] = {std::move(source), std::move(stft[0])};
        Ort::Value out[] = {std::move(result[0]), Ort::Value{nullptr}};
        network.Run(options, inputs, in, 2, outputs, out, 2);
        padding.Run(options, outputs+1, out+1, 1, outputs+2, result+1, 1);
    }
};
