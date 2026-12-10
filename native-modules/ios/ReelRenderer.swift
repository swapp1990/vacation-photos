import Foundation
import AVFoundation
import CoreImage
import ImageIO
import UIKit

/// Renders a vertical slideshow video (a "reel") from photos on disk.
/// The plan comes from src/utils/reelPlan.js: frame size, fps, and for each
/// slide a file URI, start time, duration and pan/zoom motion, plus optional
/// title and outro text. Output: an H.264 .mp4 in the temporary directory.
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
        let url = try ReelWriter(spec: spec).write()
        let result: [String: Any] = [
          "uri": url.absoluteString,
          "durationMs": spec.durationMs,
          "width": spec.width,
          "height": spec.height,
          "renderMs": Int(Date().timeIntervalSince(started) * 1000),
        ]
        resolve(result)
      } catch {
        reject("reel_render_failed", error.localizedDescription, error)
      }
    }
  }
}

// MARK: - Plan

enum ReelError: LocalizedError {
  case invalidPlan(String)
  case imageLoad(String)
  case writer(String)

  var errorDescription: String? {
    switch self {
    case .invalidPlan(let detail): return "Invalid reel plan: \(detail)"
    case .imageLoad(let name): return "Could not load photo \(name)"
    case .writer(let detail): return "Video writer failed: \(detail)"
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
        )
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

final class ReelWriter {
  private let spec: ReelSpec
  private let bounds: CGRect
  private let ciContext: CIContext
  private let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)!
  private var imageCache: [Int: CIImage] = [:]
  private var titleImage: CIImage?
  private var outroImage: CIImage?

  init(spec: ReelSpec) {
    self.spec = spec
    self.bounds = CGRect(x: 0, y: 0, width: spec.width, height: spec.height)
    self.ciContext = CIContext(options: [.workingColorSpace: CGColorSpace(name: CGColorSpace.sRGB)!])
  }

  func write() throws -> URL {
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
    return outputURL
  }

  // Slides are drawn in order, so during a crossfade the next slide fades in
  // over the current one.
  private func composeFrame(atMs timeMs: Double) throws -> CIImage {
    var frame = CIImage(color: CIColor.black).cropped(to: bounds)

    for (index, slide) in spec.slides.enumerated() {
      let localMs = timeMs - slide.startMs
      if localMs >= slide.durationMs {
        imageCache[index] = nil
        continue
      }
      if localMs < 0 { continue }

      let source = try image(at: index)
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
