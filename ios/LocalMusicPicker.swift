import AVFoundation
import MediaPlayer
import React
import UIKit

/// Selects only device-local, unprotected media. No MusicKit catalog or stream access.
@objc(LocalMusicPicker)
final class LocalMusicPicker: NSObject, RCTBridgeModule, MPMediaPickerControllerDelegate, UIAdaptivePresentationControllerDelegate {
  static func moduleName() -> String! { "LocalMusicPicker" }
  @objc static func requiresMainQueueSetup() -> Bool { true }
  @objc var methodQueue: DispatchQueue! { DispatchQueue.main }

  private final class Request {
    let resolve: RCTPromiseResolveBlock
    let reject: RCTPromiseRejectBlock
    var exporter: AVAssetExportSession?
    var timeout: DispatchWorkItem?
    var output: URL?
    var preparing = false
    init(_ resolve: @escaping RCTPromiseResolveBlock, _ reject: @escaping RCTPromiseRejectBlock) {
      self.resolve = resolve; self.reject = reject
    }
  }
  private var current: Request?
  private weak var picker: MPMediaPickerController?
  private var files: [String: URL] = [:]
  private var invalidated = false
  private let preparations: OperationQueue = {
    let queue = OperationQueue()
    queue.qualityOfService = .userInitiated
    queue.maxConcurrentOperationCount = 1
    return queue
  }()

  @objc func pickSong(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    guard !invalidated else { reject("AnalysisUnsupported", "Module unavailable", nil); return }
    guard current == nil, preparations.operationCount < 2 else { reject("Busy", "Selection already active", nil); return }
    let request = Request(resolve, reject)
    current = request
    let present = { [weak self, weak request] in
      DispatchQueue.main.async {
        guard let self = self, let request = request, self.current === request else { return }
        guard MPMediaLibrary.authorizationStatus() == .authorized else {
          self.fail(request, "MusicPermissionDenied"); return
        }
        guard let presenter = RCTPresentedViewController(), presenter.viewIfLoaded?.window != nil,
              !presenter.isBeingDismissed else {
          self.fail(request, "MusicUnavailable"); return
        }
        let picker = MPMediaPickerController(mediaTypes: .music)
        picker.delegate = self
        picker.allowsPickingMultipleItems = false
        picker.showsCloudItems = false
        picker.showsItemsWithProtectedAssets = false
        if let popover = picker.popoverPresentationController {
          popover.sourceView = presenter.view
          popover.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 1, height: 1)
          popover.permittedArrowDirections = []
        }
        self.picker = picker
        presenter.present(picker, animated: true)
        picker.presentationController?.delegate = self
      }
    }
    if MPMediaLibrary.authorizationStatus() == .notDetermined {
      MPMediaLibrary.requestAuthorization { _ in present() }
    } else { present() }
  }

  func mediaPickerDidCancel(_ mediaPicker: MPMediaPickerController) {
    guard picker === mediaPicker else { return }
    picker = nil
    mediaPicker.dismiss(animated: true)
    if let request = current { fail(request, "Cancelled") }
  }

  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    guard let picker = picker, presentationController.presentedViewController === picker else { return }
    self.picker = nil
    if let request = current { fail(request, "Cancelled") }
  }

  func mediaPicker(_ mediaPicker: MPMediaPickerController, didPickMediaItems collection: MPMediaItemCollection) {
    guard picker === mediaPicker else { return }
    picker = nil
    mediaPicker.dismiss(animated: true)
    guard let request = current, !request.preparing else { return }
    guard let item = collection.items.first else { fail(request, "Cancelled"); return }
    guard !item.hasProtectedAsset else { fail(request, "ProtectedSong"); return }
    guard !item.isCloudItem, let source = item.assetURL,
          source.isFileURL || source.scheme?.lowercased() == "ipod-library" else {
      fail(request, "MusicSongUnavailable"); return
    }
    guard item.playbackDuration.isFinite, item.playbackDuration >= 1 else { fail(request, "AudioTooShort"); return }
    guard item.playbackDuration <= 900 else { fail(request, "AudioTooLong"); return }
    request.preparing = true
    let title = item.title ?? ""
    let artist = item.artist ?? ""
    let token = UUID().uuidString
    let output = FileManager.default.temporaryDirectory.appendingPathComponent("freetune-chords-\(token).m4a")
    request.output = output
    let timeout = DispatchWorkItem { [weak self, weak request] in
      guard let self = self, let request = request else { return }
      self.fail(request, "FileReadTimeout")
    }
    request.timeout = timeout
    DispatchQueue.main.asyncAfter(deadline: .now() + 60, execute: timeout)
    // Metadata loading and export preparation must not stall the picker/main thread.
    preparations.addOperation { [weak self, weak request] in
      guard request != nil else { return }
      let exporter = AVAssetExportSession(asset: AVURLAsset(url: source), presetName: AVAssetExportPresetAppleM4A)
      DispatchQueue.main.async {
        guard let self = self, let request = request, self.current === request else { return }
        guard let exporter = exporter else { self.fail(request, "UnsupportedAudio"); return }
        request.exporter = exporter
        exporter.outputURL = output
        exporter.outputFileType = .m4a
        exporter.exportAsynchronously { [weak self, weak request] in
          DispatchQueue.main.async {
            guard let self = self, let request = request, self.current === request else {
              try? FileManager.default.removeItem(at: output); return
            }
            guard exporter.status == .completed else { self.fail(request, "AudioDecodeFailed"); return }
            request.timeout?.cancel()
            self.files[token] = output
            self.current = nil
            request.resolve(["token": token, "uri": output.absoluteString, "title": title, "artist": artist])
          }
        }
      }
    }
  }

  private func fail(_ request: Request, _ code: String) {
    guard current === request else { return }
    current = nil
    request.timeout?.cancel()
    request.exporter?.cancelExport()
    if let output = request.output { try? FileManager.default.removeItem(at: output) }
    request.reject(code, code, nil)
  }

  @objc func cancelSelection() {
    if let request = current {
      let presentedPicker = picker
      picker = nil
      presentedPicker?.dismiss(animated: true)
      fail(request, "Cancelled")
    }
  }

  @objc func releaseSong(_ token: String) {
    // Tokens only: callers cannot supply a path to delete or touch the Music library.
    if let output = files.removeValue(forKey: token) { try? FileManager.default.removeItem(at: output) }
  }

  @objc func invalidate() {
    DispatchQueue.main.async {
      self.invalidated = true
      self.preparations.cancelAllOperations()
      self.cancelSelection()
      for token in Array(self.files.keys) { self.releaseSong(token) }
    }
  }
}
