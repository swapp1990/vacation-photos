import Foundation
import AVFoundation
import CoreImage
import ImageIO
import UIKit

/// Renders a vertical video (a "reel") from photos and video clips on disk.
/// The plan comes from src/utils/reelPlan.js: frame size, fps, and for each
/// slide a file URI, start time, duration and pan/zoom motion (and for a clip,
/// where in the video to start), plus optional title and outro text.
/// Clips keep their own sound, faded at the cuts. Output: an H.264 .mp4 (with
/// AAC sound when a clip had some) in the temporary directory.
@objc(ReelRenderer)
class ReelRenderer: NSObject {

  private let renderQueue = DispatchQueue(label: "com.swapp1990.vacationphotos.reelrenderer", qos: .userInitiated)

  @objc static func requiresMainQueueSetup() -> Bool {
    return false
  }

  @objc(render:resolver:rejecter:)
  func render(_ plan: NSDictionary,
              resolver resolve: @escaping RCTPromiseResolveBlock,
              rejecter reject: @escaping RCTPromiseRejectBlock) {
    renderQueue.async {
      do {
        let spec = try ReelSpec(plan: plan)
        let started = Date()
        let output = try ReelWriter(spec: spec).write()
        var result: [String: Any] = [
          "uri": output.url.absoluteString,
          "sound": output.sound,
          "durationMs": spec.durationMs,
          "width": spec.width,
          "height": spec.height,
          "renderMs": Int(Date().timeIntervalSince(started) * 1000),
        ]
        if let soundError = output.soundError {
          result["soundError"] = soundError
        }
        resolve(result)
      } catch {
        reject("reel_render_failed", error.localizedDescription, error)
      }
    }
  }

  /// Small JPEG frames from a clip at the given times, for the AI editor,
  /// with how bright each frame is and how much the picture changes in the
  /// next quarter second, plus the clip's loudness for each second.
  /// options: { timesMs: [Number], maxSize: Number, quality: Number }
  @objc(sampleClip:options:resolver:rejecter:)
  func sampleClip(_ uri: String,
                  options: NSDictionary,
                  resolver resolve: @escaping RCTPromiseResolveBlock,
                  rejecter reject: @escaping RCTPromiseRejectBlock) {
    sampleQueue.async {
      do {
        let times = (options["timesMs"] as? [NSNumber])?.map { $0.doubleValue } ?? []
        let result = try ClipSampler.sample(
          url: fileURL(from: uri),
          timesMs: times,
          maxSize: CGFloat(number(options, "maxSize") ?? 384),
          quality: CGFloat(number(options, "quality") ?? 0.6)
        )
        resolve(result)
      } catch {
        reject("clip_sample_failed", error.localizedDescription, error)
      }
    }
  }

  private let sampleQueue = DispatchQueue(label: "com.swapp1990.vacationphotos.clipsampler", qos: .userInitiated)
}

// MARK: - Sampling for the AI editor

enum ClipSampler {
  // Gap between the two frames compared to measure motion
  static let motionGapMs: Double = 250

  static func sample(url: URL, timesMs: [Double], maxSize: CGFloat, quality: CGFloat) throws -> [String: Any] {
    let asset = AVURLAsset(url: url)
    guard !asset.tracks(withMediaType: .video).isEmpty else {
      throw ReelError.videoLoad(url.lastPathComponent)
    }
    let generator = AVAssetImageGenerator(asset: asset)
    generator.appliesPreferredTrackTransform = true
    generator.maximumSize = CGSize(width: maxSize, height: maxSize)
    let tolerance = CMTime(value: 1, timescale: 30)
    generator.requestedTimeToleranceBefore = tolerance
    generator.requestedTimeToleranceAfter = tolerance

    let durationMs = asset.duration.seconds * 1000
    let lastMs = max(0, durationMs - 50)
    func image(atMs ms: Double) throws -> CGImage {
      return try generator.copyCGImage(at: CMTime(seconds: ms / 1000, preferredTimescale: 600), actualTime: nil)
    }

    var frames: [[String: Any]] = []
    for requested in timesMs {
      let at = min(max(0, requested), lastMs)
      let picture = try image(atMs: at)
      guard let jpeg = UIImage(cgImage: picture).jpegData(compressionQuality: quality) else {
        throw ReelError.videoLoad(url.lastPathComponent)
      }
      let thumb = GrayThumb(picture)
      var frame: [String: Any] = [
        "timeMs": Int(at.rounded()),
        "width": picture.width,
        "height": picture.height,
        "base64": jpeg.base64EncodedString(),
        "brightness": rounded(thumb.mean),
      ]
      let nextAt = min(at + motionGapMs, lastMs)
      if nextAt > at, let next = try? image(atMs: nextAt) {
        frame["motion"] = rounded(thumb.difference(GrayThumb(next)))
      }
      frames.append(frame)
    }

    return [
      "durationMs": Int(durationMs.rounded()),
      "frames": frames,
      "loudnessDb": loudnessPerSecond(asset),
    ]
  }

  /// Loudness of each second of the clip's sound, in dB below full scale
  /// (-90 is silence). Empty when the clip has no sound.
  static func loudnessPerSecond(_ asset: AVAsset) -> [Double] {
    guard let track = asset.tracks(withMediaType: .audio).first,
          let reader = try? AVAssetReader(asset: asset) else {
      return []
    }
    let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
      AVFormatIDKey: kAudioFormatLinearPCM,
      AVLinearPCMBitDepthKey: 32,
      AVLinearPCMIsFloatKey: true,
      AVLinearPCMIsBigEndianKey: false,
      AVLinearPCMIsNonInterleaved: false,
    ])
    guard reader.canAdd(output) else { return [] }
    reader.add(output)
    guard reader.startReading() else { return [] }

    var sums: [Double] = []
    var counts: [Int] = []
    while let buffer = output.copyNextSampleBuffer() {
      guard let block = CMSampleBufferGetDataBuffer(buffer) else { continue }
      var length = 0
      var pointer: UnsafeMutablePointer<Int8>?
      guard CMBlockBufferGetDataPointer(block, atOffset: 0, lengthAtOffsetOut: &length,
                                        totalLengthOut: nil, dataPointerOut: &pointer) == kCMBlockBufferNoErr,
            let bytes = pointer else { continue }
      let count = length / MemoryLayout<Float>.size
      var sum: Double = 0
      bytes.withMemoryRebound(to: Float.self, capacity: count) { samples in
        for i in 0..<count {
          let value = Double(samples[i])
          sum += value * value
        }
      }
      let second = max(0, Int(CMSampleBufferGetPresentationTimeStamp(buffer).seconds))
      while sums.count <= second {
        sums.append(0)
        counts.append(0)
      }
      sums[second] += sum
      counts[second] += count
    }
    return zip(sums, counts).map { sum, count in
      guard count > 0 else { return -90 }
      return (max(-90, 10 * log10(sum / Double(count) + 1e-12)) * 10).rounded() / 10
    }
  }

  private static func rounded(_ value: Double) -> Double {
    return (value * 1000).rounded() / 1000
  }
}

/// A 32x32 grayscale copy of a frame, to measure brightness and change.
struct GrayThumb {
  static let side = 32
  let pixels: [UInt8]

  init(_ image: CGImage) {
    var buffer = [UInt8](repeating: 0, count: GrayThumb.side * GrayThumb.side)
    buffer.withUnsafeMutableBytes { raw in
      guard let context = CGContext(
        data: raw.baseAddress, width: GrayThumb.side, height: GrayThumb.side,
        bitsPerComponent: 8, bytesPerRow: GrayThumb.side,
        space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue
      ) else { return }
      context.interpolationQuality = .medium
      context.draw(image, in: CGRect(x: 0, y: 0, width: GrayThumb.side, height: GrayThumb.side))
    }
    pixels = buffer
  }

  /// 0 (black) to 1 (white)
  var mean: Double {
    return Double(pixels.reduce(0) { $0 + Int($1) }) / Double(pixels.count) / 255
  }

  /// 0 (same picture) to 1
  func difference(_ other: GrayThumb) -> Double {
    let total = zip(pixels, other.pixels).reduce(0) { $0 + abs(Int($1.0) - Int($1.1)) }
    return Double(total) / Double(pixels.count) / 255
  }
}

// MARK: - Plan

enum ReelError: LocalizedError {
  case invalidPlan(String)
  case imageLoad(String)
  case videoLoad(String)
  case writer(String)
  case sound(String)

  var errorDescription: String? {
    switch self {
    case .invalidPlan(let detail): return "Invalid reel plan: \(detail)"
    case .imageLoad(let name): return "Could not load photo \(name)"
    case .videoLoad(let name): return "Could not read video \(name)"
    case .writer(let detail): return "Video writer failed: \(detail)"
    case .sound(let detail): return "Could not add clip sound: \(detail)"
    }
  }
}

struct ReelMotion {
  let fromScale: CGFloat
  let toScale: CGFloat
  let fromX: CGFloat
  let fromY: CGFloat
  let toX: CGFloat
  let toY: CGFloat
}

struct ReelSlide {
  let url: URL
  let startMs: Double
  let durationMs: Double
  let motion: ReelMotion
  /// A video clip, played from clipStartMs, rather than a photo
  let isVideo: Bool
  let clipStartMs: Double
}

struct ReelText {
  let text: String
  let subtitle: String
  let large: Bool
  let startMs: Double
  let endMs: Double
  let fadeMs: Double
}

private func number(_ dict: NSDictionary, _ key: String) -> Double? {
  return (dict[key] as? NSNumber)?.doubleValue
}

private func fileURL(from uri: String) -> URL {
  if uri.hasPrefix("file://"), let url = URL(string: uri) {
    return url
  }
  return URL(fileURLWithPath: uri)
}

struct ReelSpec {
  let width: Int
  let height: Int
  let fps: Int
  let bitRate: Int
  let transitionMs: Double
  let durationMs: Double
  let slides: [ReelSlide]
  let title: ReelText?
  let outro: ReelText?

  init(plan: NSDictionary) throws {
    guard let width = number(plan, "width"), let height = number(plan, "height"),
          let fps = number(plan, "fps"), let durationMs = number(plan, "durationMs"),
          width > 0, height > 0, fps > 0, durationMs > 0 else {
      throw ReelError.invalidPlan("missing width, height, fps or durationMs")
    }
    // H.264 needs even dimensions.
    self.width = Int(width) / 2 * 2
    self.height = Int(height) / 2 * 2
    self.fps = Int(fps)
    self.bitRate = Int(number(plan, "bitRate") ?? 10_000_000)
    self.transitionMs = number(plan, "transitionMs") ?? 500
    self.durationMs = durationMs

    guard let rawSlides = plan["slides"] as? [NSDictionary], !rawSlides.isEmpty else {
      throw ReelError.invalidPlan("no slides")
    }
    self.slides = try rawSlides.map { (raw: NSDictionary) -> ReelSlide in
      guard let uri = raw["uri"] as? String,
            let startMs = number(raw, "startMs"),
            let slideMs = number(raw, "durationMs"),
            let motion = raw["motion"] as? NSDictionary else {
        throw ReelError.invalidPlan("slide is missing uri, startMs, durationMs or motion")
      }
      func value(_ key: String, _ fallback: Double) -> CGFloat {
        return CGFloat(number(motion, key) ?? fallback)
      }
      return ReelSlide(
        url: fileURL(from: uri),
        startMs: startMs,
        durationMs: slideMs,
        motion: ReelMotion(
          fromScale: max(1, value("fromScale", 1)),
          toScale: max(1, value("toScale", 1)),
          fromX: value("fromX", 0.5),
          fromY: value("fromY", 0.5),
          toX: value("toX", 0.5),
          toY: value("toY", 0.5)
        ),
        isVideo: (raw["kind"] as? String) == "video",
        clipStartMs: max(0, number(raw, "clipStartMs") ?? 0)
      )
    }

    self.title = ReelSpec.text(plan["title"] as? NSDictionary)
    self.outro = ReelSpec.text(plan["outro"] as? NSDictionary)
  }

  private static func text(_ raw: NSDictionary?) -> ReelText? {
    guard let raw = raw, let text = raw["text"] as? String, !text.isEmpty,
          let startMs = number(raw, "startMs"), let endMs = number(raw, "endMs") else {
      return nil
    }
    return ReelText(
      text: text,
      subtitle: raw["subtitle"] as? String ?? "",
      large: (raw["size"] as? String) != "small",
      startMs: startMs,
      endMs: endMs,
      fadeMs: max(1, number(raw, "fadeMs") ?? 350)
    )
  }
}

// MARK: - Writer

struct ReelOutput {
  let url: URL
  /// "kept": clips brought their sound; "none": nothing to keep;
  /// "failed": sound couldn't be added, so the reel is silent (see soundError)
  let sound: String
  let soundError: String?
}

final class ReelWriter {
  private let spec: ReelSpec
  private let bounds: CGRect
  private let ciContext: CIContext
  private let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)!
  private var imageCache: [Int: CIImage] = [:]
  private var clipReaders: [Int: ClipReader] = [:]
  private var titleImage: CIImage?
  private var outroImage: CIImage?

  init(spec: ReelSpec) {
    self.spec = spec
    self.bounds = CGRect(x: 0, y: 0, width: spec.width, height: spec.height)
    self.ciContext = CIContext(options: [.workingColorSpace: CGColorSpace(name: CGColorSpace.sRGB)!])
  }

  func write() throws -> ReelOutput {
    let outputURL = FileManager.default.temporaryDirectory
      .appendingPathComponent("reel-\(UUID().uuidString).mp4")

    let writer = try AVAssetWriter(outputURL: outputURL, fileType: .mp4)
    let settings: [String: Any] = [
      AVVideoCodecKey: AVVideoCodecType.h264,
      AVVideoWidthKey: spec.width,
      AVVideoHeightKey: spec.height,
      AVVideoCompressionPropertiesKey: [
        AVVideoAverageBitRateKey: spec.bitRate,
        AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
        AVVideoMaxKeyFrameIntervalKey: spec.fps * 2,
      ] as [String: Any],
    ]
    let input = AVAssetWriterInput(mediaType: .video, outputSettings: settings)
    input.expectsMediaDataInRealTime = false
    let adaptor = AVAssetWriterInputPixelBufferAdaptor(
      assetWriterInput: input,
      sourcePixelBufferAttributes: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
        kCVPixelBufferWidthKey as String: spec.width,
        kCVPixelBufferHeightKey as String: spec.height,
        kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any](),
      ]
    )
    guard writer.canAdd(input) else {
      throw ReelError.writer("cannot add video input")
    }
    writer.add(input)

    if let title = spec.title {
      titleImage = TextOverlay.image(for: title, width: spec.width, height: spec.height)
    }
    if let outro = spec.outro {
      outroImage = TextOverlay.image(for: outro, width: spec.width, height: spec.height)
    }

    guard writer.startWriting() else {
      throw ReelError.writer(writer.error?.localizedDescription ?? "startWriting failed")
    }
    writer.startSession(atSourceTime: .zero)

    let totalFrames = max(1, Int((spec.durationMs / 1000.0 * Double(spec.fps)).rounded()))
    do {
      for frameIndex in 0..<totalFrames {
        try autoreleasepool {
          let timeMs = Double(frameIndex) * 1000.0 / Double(spec.fps)
          let frame = try composeFrame(atMs: timeMs)

          while !input.isReadyForMoreMediaData {
            if writer.status != .writing {
              throw ReelError.writer(writer.error?.localizedDescription ?? "writer stopped")
            }
            Thread.sleep(forTimeInterval: 0.002)
          }
          guard let pool = adaptor.pixelBufferPool else {
            throw ReelError.writer("no pixel buffer pool")
          }
          var pixelBuffer: CVPixelBuffer?
          CVPixelBufferPoolCreatePixelBuffer(nil, pool, &pixelBuffer)
          guard let buffer = pixelBuffer else {
            throw ReelError.writer("could not create a pixel buffer")
          }
          ciContext.render(frame, to: buffer, bounds: bounds, colorSpace: colorSpace)
          let time = CMTime(value: CMTimeValue(frameIndex), timescale: CMTimeScale(spec.fps))
          if !adaptor.append(buffer, withPresentationTime: time) {
            throw ReelError.writer(writer.error?.localizedDescription ?? "could not append frame \(frameIndex)")
          }
        }
      }
    } catch {
      writer.cancelWriting()
      try? FileManager.default.removeItem(at: outputURL)
      throw error
    }

    input.markAsFinished()
    let done = DispatchSemaphore(value: 0)
    writer.finishWriting { done.signal() }
    done.wait()
    guard writer.status == .completed else {
      throw ReelError.writer(writer.error?.localizedDescription ?? "finishWriting failed")
    }
    clipReaders.removeAll()

    guard spec.slides.contains(where: { $0.isVideo }) else {
      return ReelOutput(url: outputURL, sound: "none", soundError: nil)
    }
    do {
      guard let withSound = try ClipSound.add(to: outputURL, spec: spec) else {
        return ReelOutput(url: outputURL, sound: "none", soundError: nil)
      }
      try? FileManager.default.removeItem(at: outputURL)
      return ReelOutput(url: withSound, sound: "kept", soundError: nil)
    } catch {
      return ReelOutput(url: outputURL, sound: "failed", soundError: error.localizedDescription)
    }
  }

  // Slides are drawn in order, so during a crossfade the next slide fades in
  // over the current one.
  private func composeFrame(atMs timeMs: Double) throws -> CIImage {
    var frame = CIImage(color: CIColor.black).cropped(to: bounds)

    for (index, slide) in spec.slides.enumerated() {
      let localMs = timeMs - slide.startMs
      if localMs >= slide.durationMs {
        imageCache[index] = nil
        clipReaders[index] = nil
        continue
      }
      if localMs < 0 { continue }

      let source = slide.isVideo ? try clipFrame(at: index, localMs: localMs) : try image(at: index)
      let progress = CGFloat(localMs / slide.durationMs)
      var layer = kenBurns(source, motion: slide.motion, progress: progress)
      if index > 0 && localMs < spec.transitionMs {
        layer = withAlpha(layer, CGFloat(localMs / spec.transitionMs))
      }
      frame = layer.composited(over: frame)
    }

    if let title = spec.title, let image = titleImage {
      frame = overlay(image, text: title, atMs: timeMs, on: frame)
    }
    if let outro = spec.outro, let image = outroImage {
      frame = overlay(image, text: outro, atMs: timeMs, on: frame)
    }
    return frame.cropped(to: bounds)
  }

  private func overlay(_ image: CIImage, text: ReelText, atMs timeMs: Double, on frame: CIImage) -> CIImage {
    let fadeIn = (timeMs - text.startMs) / text.fadeMs
    let fadeOut = (text.endMs - timeMs) / text.fadeMs
    let alpha = CGFloat(min(1, max(0, min(fadeIn, fadeOut))))
    guard alpha > 0 else { return frame }
    return withAlpha(image, alpha).composited(over: frame)
  }

  private func clipFrame(at index: Int, localMs: Double) throws -> CIImage {
    let slide = spec.slides[index]
    let reader: ClipReader
    if let open = clipReaders[index] {
      reader = open
    } else {
      reader = try ClipReader(url: slide.url, startMs: slide.clipStartMs, durationMs: slide.durationMs)
      clipReaders[index] = reader
    }
    guard let frame = reader.frame(atMs: slide.clipStartMs + localMs) else {
      throw ReelError.videoLoad(slide.url.lastPathComponent)
    }
    return frame
  }

  private func image(at index: Int) throws -> CIImage {
    if let cached = imageCache[index] {
      return cached
    }
    let url = spec.slides[index].url
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let cgImage = CGImageSourceCreateImageAtIndex(
            source, 0, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary) else {
      throw ReelError.imageLoad(url.lastPathComponent)
    }
    var image = CIImage(cgImage: cgImage)
    if let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
       let orientation = (properties[kCGImagePropertyOrientation] as? NSNumber)?.int32Value,
       orientation != 1 {
      image = image.oriented(forExifOrientation: orientation)
    }
    let origin = image.extent.origin
    image = image.transformed(by: CGAffineTransform(translationX: -origin.x, y: -origin.y))
    imageCache[index] = image
    return image
  }

  // Scale the photo to cover the frame times the zoom, then shift it so the
  // chosen part (x/y from 0 to 1, y measured from the top) is in view.
  private func kenBurns(_ image: CIImage, motion: ReelMotion, progress: CGFloat) -> CIImage {
    let frameWidth = CGFloat(spec.width)
    let frameHeight = CGFloat(spec.height)
    let imageWidth = image.extent.width
    let imageHeight = image.extent.height

    let zoom = motion.fromScale + (motion.toScale - motion.fromScale) * progress
    let focusX = motion.fromX + (motion.toX - motion.fromX) * progress
    let focusY = motion.fromY + (motion.toY - motion.fromY) * progress

    let scale = max(frameWidth / imageWidth, frameHeight / imageHeight) * zoom
    let scaledWidth = imageWidth * scale
    let scaledHeight = imageHeight * scale
    let offsetX = -(scaledWidth - frameWidth) * focusX
    // Core Image's origin is bottom-left, so y = 0 (top) means the largest shift down.
    let offsetY = -(scaledHeight - frameHeight) * (1 - focusY)

    return image
      .transformed(by: CGAffineTransform(scaleX: scale, y: scale))
      .transformed(by: CGAffineTransform(translationX: offsetX, y: offsetY))
      .cropped(to: bounds)
  }

  private func withAlpha(_ image: CIImage, _ alpha: CGFloat) -> CIImage {
    if alpha >= 1 { return image }
    return image.applyingFilter("CIColorMatrix", parameters: [
      "inputAVector": CIVector(x: 0, y: 0, z: 0, w: alpha),
    ])
  }
}

// MARK: - Clips

/// Reads one clip's frames in order, for a stretch of the video. Asked for a
/// time, it returns the last frame shown at or before it; past the end of the
/// video it keeps returning the last frame.
final class ClipReader {
  private let reader: AVAssetReader
  private let output: AVAssetReaderTrackOutput
  private let orientation: CGImagePropertyOrientation
  private var current: CMSampleBuffer?
  private var pending: CMSampleBuffer?
  private var finished = false

  init(url: URL, startMs: Double, durationMs: Double) throws {
    let asset = AVURLAsset(url: url)
    guard let track = asset.tracks(withMediaType: .video).first else {
      throw ReelError.videoLoad(url.lastPathComponent)
    }
    reader = try AVAssetReader(asset: asset)
    reader.timeRange = CMTimeRange(
      start: CMTime(seconds: startMs / 1000, preferredTimescale: 600),
      duration: CMTime(seconds: (durationMs + 200) / 1000, preferredTimescale: 600)
    )
    output = AVAssetReaderTrackOutput(track: track, outputSettings: [
      kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
    ])
    output.alwaysCopiesSampleData = false
    guard reader.canAdd(output) else {
      throw ReelError.videoLoad(url.lastPathComponent)
    }
    reader.add(output)
    guard reader.startReading() else {
      throw ReelError.videoLoad(url.lastPathComponent)
    }
    orientation = ClipReader.orientation(of: track.preferredTransform)
  }

  deinit {
    reader.cancelReading()
  }

  /// `ms` is a time in the whole video, not in the stretch being read.
  func frame(atMs ms: Double) -> CIImage? {
    let target = ms / 1000
    while !finished {
      if pending == nil {
        guard let next = output.copyNextSampleBuffer() else {
          finished = true
          break
        }
        if CMSampleBufferGetImageBuffer(next) == nil { continue }
        pending = next
      }
      let time = CMSampleBufferGetPresentationTimeStamp(pending!).seconds
      if current != nil && time > target + 0.0005 { break }
      current = pending
      pending = nil
      if time > target { break }
    }
    guard let sample = current, let buffer = CMSampleBufferGetImageBuffer(sample) else {
      return nil
    }
    var image = CIImage(cvPixelBuffer: buffer).oriented(orientation)
    let origin = image.extent.origin
    image = image.transformed(by: CGAffineTransform(translationX: -origin.x, y: -origin.y))
    return image
  }

  // Phones store most videos sideways with a rotation to apply on playback.
  private static func orientation(of t: CGAffineTransform) -> CGImagePropertyOrientation {
    if t.a == 0 && t.b == 1 && t.c == -1 && t.d == 0 { return .right }
    if t.a == 0 && t.b == -1 && t.c == 1 && t.d == 0 { return .left }
    if t.a == -1 && t.b == 0 && t.c == 0 && t.d == -1 { return .down }
    return .up
  }
}

/// Lays each clip's own sound under its shot and adds it to the silent video.
/// Sound fades in and out over the crossfades, so cuts don't click. Clips
/// alternate between two sound tracks, so during a crossfade one clip fades
/// out while the next fades in.
enum ClipSound {
  private static let edgeFadeInMs = 80.0
  private static let endFadeOutMs = 400.0

  /// The video with sound, or nil when no clip has any.
  static func add(to videoURL: URL, spec: ReelSpec) throws -> URL? {
    let composition = AVMutableComposition()
    var tracks: [AVMutableCompositionTrack] = []
    var mixes: [AVMutableAudioMixInputParameters] = []
    var firstSoundMs: Double?
    var placed = 0

    for slide in spec.slides where slide.isVideo {
      let asset = AVURLAsset(url: slide.url)
      guard let source = asset.tracks(withMediaType: .audio).first else { continue }
      let lengthMs = min(slide.durationMs, asset.duration.seconds * 1000 - slide.clipStartMs)
      guard lengthMs > 50 else { continue }

      if tracks.count < 2 {
        guard let track = composition.addMutableTrack(
          withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid) else {
          throw ReelError.sound("could not add a sound track")
        }
        tracks.append(track)
        mixes.append(AVMutableAudioMixInputParameters(track: track))
      }
      let lane = placed % 2
      try tracks[lane].insertTimeRange(
        CMTimeRange(start: time(slide.clipStartMs), duration: time(lengthMs)),
        of: source,
        at: time(slide.startMs)
      )

      let endMs = slide.startMs + lengthMs
      let fadeInMs = min(slide.startMs <= 0 ? edgeFadeInMs : spec.transitionMs, lengthMs / 2)
      let fadeOutMs = min(endMs >= spec.durationMs - 1 ? endFadeOutMs : spec.transitionMs, lengthMs / 2)
      mixes[lane].setVolumeRamp(
        fromStartVolume: 0, toEndVolume: 1,
        timeRange: CMTimeRange(start: time(slide.startMs), duration: time(fadeInMs)))
      mixes[lane].setVolumeRamp(
        fromStartVolume: 1, toEndVolume: 0,
        timeRange: CMTimeRange(start: time(endMs - fadeOutMs), duration: time(fadeOutMs)))

      firstSoundMs = firstSoundMs ?? slide.startMs
      placed += 1
    }
    guard let soundStartMs = firstSoundMs else { return nil }

    let directory = FileManager.default.temporaryDirectory
    let soundURL = directory.appendingPathComponent("reel-sound-\(UUID().uuidString).m4a")
    let outputURL = directory.appendingPathComponent("reel-\(UUID().uuidString).mp4")
    defer { try? FileManager.default.removeItem(at: soundURL) }

    // Mix the clips' sound down to one track
    let mix = AVMutableAudioMix()
    mix.inputParameters = mixes
    guard let soundExport = AVAssetExportSession(asset: composition, presetName: AVAssetExportPresetAppleM4A) else {
      throw ReelError.sound("no sound exporter")
    }
    soundExport.outputURL = soundURL
    soundExport.outputFileType = .m4a
    soundExport.audioMix = mix
    let soundEnd = CMTimeMinimum(composition.duration, time(spec.durationMs))
    soundExport.timeRange = CMTimeRange(start: time(soundStartMs), end: soundEnd)
    try run(soundExport)

    // Put it under the video, without re-encoding the video
    let video = AVURLAsset(url: videoURL)
    let sound = AVURLAsset(url: soundURL)
    let final = AVMutableComposition()
    guard let videoSource = video.tracks(withMediaType: .video).first,
          let soundSource = sound.tracks(withMediaType: .audio).first,
          let videoTrack = final.addMutableTrack(withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid),
          let soundTrack = final.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid) else {
      throw ReelError.sound("could not combine video and sound")
    }
    try videoTrack.insertTimeRange(CMTimeRange(start: .zero, duration: video.duration), of: videoSource, at: .zero)
    let soundAt = time(soundStartMs)
    let soundLength = CMTimeMinimum(sound.duration, CMTimeSubtract(video.duration, soundAt))
    if soundLength > .zero {
      try soundTrack.insertTimeRange(CMTimeRange(start: .zero, duration: soundLength), of: soundSource, at: soundAt)
    }
    guard let muxExport = AVAssetExportSession(asset: final, presetName: AVAssetExportPresetPassthrough) else {
      throw ReelError.sound("no exporter")
    }
    muxExport.outputURL = outputURL
    muxExport.outputFileType = .mp4
    do {
      try run(muxExport)
    } catch {
      try? FileManager.default.removeItem(at: outputURL)
      throw error
    }
    return outputURL
  }

  private static func time(_ ms: Double) -> CMTime {
    return CMTime(seconds: max(0, ms) / 1000, preferredTimescale: 48_000)
  }

  private static func run(_ export: AVAssetExportSession) throws {
    let done = DispatchSemaphore(value: 0)
    export.exportAsynchronously { done.signal() }
    done.wait()
    guard export.status == .completed else {
      throw ReelError.sound(export.error?.localizedDescription ?? "export ended with status \(export.status.rawValue)")
    }
  }
}

// MARK: - Text

/// Draws title or outro text, white with a soft shadow over a dark gradient,
/// into a transparent frame-sized image. Kept between 55% and 75% of the
/// height, clear of Instagram's own buttons and caption.
enum TextOverlay {
  static func image(for text: ReelText, width: Int, height: Int) -> CIImage? {
    let size = CGSize(width: width, height: height)
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    format.opaque = false
    let renderer = UIGraphicsImageRenderer(size: size, format: format)

    let rendered = renderer.image { context in
      let cg = context.cgContext
      let scrim = [
        UIColor.black.withAlphaComponent(0).cgColor,
        UIColor.black.withAlphaComponent(text.large ? 0.55 : 0.4).cgColor,
      ] as CFArray
      if let gradient = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: scrim, locations: [0, 1]) {
        cg.drawLinearGradient(
          gradient,
          start: CGPoint(x: 0, y: size.height * 0.4),
          end: CGPoint(x: 0, y: size.height * 0.85),
          options: [.drawsAfterEndLocation]
        )
      }

      let paragraph = NSMutableParagraphStyle()
      paragraph.alignment = .center
      let shadow = NSShadow()
      shadow.shadowColor = UIColor.black.withAlphaComponent(0.45)
      shadow.shadowBlurRadius = 14
      shadow.shadowOffset = CGSize(width: 0, height: 3)

      let titleSize: CGFloat = text.large ? (text.text.count > 14 ? 88 : 112) : 50
      let titleAttributes: [NSAttributedString.Key: Any] = [
        .font: UIFont.systemFont(ofSize: titleSize, weight: text.large ? .heavy : .semibold),
        .foregroundColor: UIColor.white,
        .paragraphStyle: paragraph,
        .shadow: shadow,
      ]
      let subtitleAttributes: [NSAttributedString.Key: Any] = [
        .font: UIFont.systemFont(ofSize: 54, weight: .semibold),
        .foregroundColor: UIColor.white.withAlphaComponent(0.92),
        .paragraphStyle: paragraph,
        .shadow: shadow,
      ]

      let maxWidth = size.width - 160
      let fit = CGSize(width: maxWidth, height: size.height)
      let titleText = text.text as NSString
      let titleHeight = ceil(titleText.boundingRect(
        with: fit, options: [.usesLineFragmentOrigin], attributes: titleAttributes, context: nil).height)
      let subtitleText = text.subtitle as NSString
      let hasSubtitle = subtitleText.length > 0
      let subtitleHeight = hasSubtitle ? ceil(subtitleText.boundingRect(
        with: fit, options: [.usesLineFragmentOrigin], attributes: subtitleAttributes, context: nil).height) : 0
      let gap: CGFloat = hasSubtitle ? 18 : 0

      let blockHeight = titleHeight + gap + subtitleHeight
      var y = size.height * 0.65 - blockHeight / 2
      titleText.draw(
        with: CGRect(x: 80, y: y, width: maxWidth, height: titleHeight),
        options: [.usesLineFragmentOrigin], attributes: titleAttributes, context: nil)
      y += titleHeight + gap
      if hasSubtitle {
        subtitleText.draw(
          with: CGRect(x: 80, y: y, width: maxWidth, height: subtitleHeight),
          options: [.usesLineFragmentOrigin], attributes: subtitleAttributes, context: nil)
      }
    }

    guard let cgImage = rendered.cgImage else { return nil }
    return CIImage(cgImage: cgImage)
  }
}
