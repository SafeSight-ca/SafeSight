import AVFoundation
import CoreTransferable
import ImageIO
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// "Import from glasses": photos and videos the glasses took on their own (no app,
/// no signal), copied to the iPhone's Photos by the Meta AI app.
///
/// A video becomes what the app captures itself: one still picture (from the middle of
/// the video) and its sound as a voice note, with the time the video was taken. The
/// server and Safi then treat it like any other photo and voice note.
enum GlassesImport {
  struct Capture {
    let photo: Data?
    let photoType: String?
    let voiceURL: URL?
    let voiceType: String?
    let takenAt: Date
  }

  /// A picked video, copied to a temporary file.
  struct PickedMovie: Transferable {
    let url: URL
    static var transferRepresentation: some TransferRepresentation {
      FileRepresentation(contentType: .movie) { SentTransferredFile($0.url) } importing: { received in
        let copy = FileManager.default.temporaryDirectory
          .appendingPathComponent(UUID().uuidString).appendingPathExtension(received.file.pathExtension.isEmpty ? "mov" : received.file.pathExtension)
        try FileManager.default.copyItem(at: received.file, to: copy)
        return PickedMovie(url: copy)
      }
    }
  }

  /// Turns one picked item into a capture. nil when it can't be read.
  static func capture(from item: PhotosPickerItem) async -> Capture? {
    if item.supportedContentTypes.contains(where: { $0.conforms(to: .movie) }) {
      guard let movie = try? await item.loadTransferable(type: PickedMovie.self) else { return nil }
      defer { try? FileManager.default.removeItem(at: movie.url) }
      return await fromVideo(movie.url)
    }
    guard let data = try? await item.loadTransferable(type: Data.self) else { return nil }
    return fromImage(data)
  }

  /// A still from the middle of the video, its sound as an m4a voice note, and when it was filmed.
  static func fromVideo(_ url: URL) async -> Capture? {
    let asset = AVURLAsset(url: url)
    let seconds = (try? await asset.load(.duration).seconds) ?? 0
    // The still: halfway in, where the worker is usually pointing at the problem.
    let generator = AVAssetImageGenerator(asset: asset)
    generator.appliesPreferredTrackTransform = true
    generator.maximumSize = CGSize(width: 2048, height: 2048)
    var jpeg: Data?
    if let still = try? await generator.image(at: CMTime(seconds: max(0, seconds / 2), preferredTimescale: 600)) {
      jpeg = UIImage(cgImage: still.image).jpegData(compressionQuality: 0.85)
    }
    // The sound: what the worker said while filming.
    var voice: URL?
    if let tracks = try? await asset.loadTracks(withMediaType: .audio), !tracks.isEmpty,
       let export = AVAssetExportSession(asset: asset, presetName: AVAssetExportPresetAppleM4A) {
      let out = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathExtension("m4a")
      export.outputURL = out
      export.outputFileType = .m4a
      await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
        export.exportAsynchronously { done.resume() }
      }
      if export.status == .completed { voice = out }
    }
    guard jpeg != nil || voice != nil else { return nil }
    var taken = Date()
    if let item = try? await asset.load(.creationDate), let date = try? await item.load(.dateValue) { taken = date }
    return Capture(photo: jpeg, photoType: jpeg == nil ? nil : "image/jpeg", voiceURL: voice, voiceType: voice == nil ? nil : "audio/m4a", takenAt: min(taken, Date()))
  }

  /// A glasses photo: kept as it is, with the time from its EXIF data.
  static func fromImage(_ data: Data) -> Capture {
    var taken = Date()
    if let source = CGImageSourceCreateWithData(data as CFData, nil),
       let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
       let exif = props[kCGImagePropertyExifDictionary] as? [CFString: Any],
       let text = exif[kCGImagePropertyExifDateTimeOriginal] as? String {
      let f = DateFormatter()
      f.locale = Locale(identifier: "en_US_POSIX")
      f.dateFormat = "yyyy:MM:dd HH:mm:ss"
      f.timeZone = .current
      if let d = f.date(from: text) { taken = min(d, Date()) }
    }
    return Capture(photo: data, photoType: FieldModel.imageType(data), voiceURL: nil, voiceType: nil, takenAt: taken)
  }
}
