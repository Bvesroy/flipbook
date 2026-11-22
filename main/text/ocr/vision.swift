// ============================================================================
// vision-ocr — Apple Vision text recognition, one process per batch of pages.
//
// Why a compiled helper instead of a Node OCR package: VNRecognizeTextRequest is
// already on every macOS, runs on the Neural Engine for the accurate level, and
// costs no download and no model file. It is the cheapest accurate OCR available
// to this application, and it reports per-word boxes, which is what the
// highlighter needs. A process spawn per batch (~120 ms) is the price of not
// shipping a native Node addon.
//
// Contract: one JSON object per line on stdout, one line per input image, either
//   {"ok":true,"file":…,"width":…,"height":…,"words":[…],"lines":[…],"engine":"vision"}
// or
//   {"ok":false,"file":…,"error":"…"}
// Coordinates are normalized 0..1 with the origin at the TOP-LEFT of the image,
// because that is the page space the rest of Flipbook uses. Vision reports
// bottom-left, so every box is flipped exactly once, here.
//
// Usage: vision-ocr --level fast|accurate --correction 0|1 --min-height 0.008 \
//                   --languages en-US,fr-FR image1.png [image2.png …]
// ============================================================================

import Foundation
import Vision
import AppKit

struct Word: Codable {
    let t: String
    let x: Double
    let y: Double
    let w: Double
    let h: Double
    let c: Double
}

struct Line: Codable {
    let t: String
    let x: Double
    let y: Double
    let w: Double
    let h: Double
    let c: Double
}

struct PageOut: Codable {
    let ok: Bool
    let file: String
    let width: Int
    let height: Int
    let words: [Word]
    let lines: [Line]
    let engine: String
    let error: String?
}

struct PageErr: Codable {
    let ok: Bool
    let file: String
    let error: String
}

func flip(_ box: CGRect) -> (Double, Double, Double, Double) {
    // Vision: origin bottom-left, y up. Page space: origin top-left, y down.
    let x = Double(box.minX)
    let y = Double(1.0 - box.maxY)
    return (x, y, Double(box.width), Double(box.height))
}

func recognize(path: String, level: VNRequestTextRecognitionLevel, correction: Bool,
               minHeight: Float, languages: [String]) -> PageOut? {
    guard let image = NSImage(contentsOfFile: path) else { return nil }
    var rect = CGRect(origin: .zero, size: image.size)
    guard let cg = image.cgImage(forProposedRect: &rect, context: nil, hints: nil) else { return nil }

    let request = VNRecognizeTextRequest()
    request.recognitionLevel = level
    request.usesLanguageCorrection = correction
    request.minimumTextHeight = minHeight
    if !languages.isEmpty {
        let supported = (try? request.supportedRecognitionLanguages()) ?? []
        let usable = languages.filter { supported.contains($0) }
        if !usable.isEmpty { request.recognitionLanguages = usable }
    }

    let handler = VNImageRequestHandler(cgImage: cg, options: [:])
    do {
        try handler.perform([request])
    } catch {
        return nil
    }

    var words: [Word] = []
    var lines: [Line] = []
    guard let observations = request.results else {
        return PageOut(ok: true, file: path, width: cg.width, height: cg.height,
                       words: [], lines: [], engine: "vision", error: nil)
    }

    for observation in observations {
        guard let candidate = observation.topCandidates(1).first else { continue }
        let text = candidate.string
        if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { continue }

        // Line box: one observation is one visual line (Vision splits on layout).
        let (lx, ly, lw, lh) = flip(observation.boundingBox)
        lines.append(Line(t: text, x: lx, y: ly, w: lw, h: lh,
                          c: Double(candidate.confidence)))

        // Word boxes: the range API is what makes per-word highlighting possible.
        var ranges: [(String, Range<String.Index>)] = []
        text.enumerateSubstrings(in: text.startIndex..<text.endIndex,
                                 options: [.byWords, .substringNotRequired]) { _, range, _, _ in
            ranges.append((String(text[range]), range))
        }
        if ranges.isEmpty {
            words.append(Word(t: text, x: lx, y: ly, w: lw, h: lh, c: Double(candidate.confidence)))
            continue
        }
        for (token, range) in ranges {
            if let box = try? candidate.boundingBox(for: range) {
                let (wx, wy, ww, wh) = flip(box.boundingBox)
                words.append(Word(t: token, x: wx, y: wy, w: ww, h: wh,
                                  c: Double(candidate.confidence)))
            } else {
                words.append(Word(t: token, x: lx, y: ly, w: lw, h: lh,
                                  c: Double(candidate.confidence)))
            }
        }
    }

    return PageOut(ok: true, file: path, width: cg.width, height: cg.height,
                   words: words, lines: lines, engine: "vision", error: nil)
}

// --------------------------------------------------------------------- main --

var args = Array(CommandLine.arguments.dropFirst())
var level: VNRequestTextRecognitionLevel = .accurate
var correction = true
var minHeight: Float = 0.008
var languages: [String] = []
var files: [String] = []

var i = 0
while i < args.count {
    let arg = args[i]
    switch arg {
    case "--level":
        i += 1
        if i < args.count { level = args[i] == "fast" ? .fast : .accurate }
    case "--correction":
        i += 1
        if i < args.count { correction = args[i] == "1" }
    case "--min-height":
        i += 1
        if i < args.count { minHeight = Float(args[i]) ?? 0.008 }
    case "--languages":
        i += 1
        if i < args.count {
            languages = args[i].split(separator: ",").map { String($0) }
        }
    default:
        files.append(arg)
    }
    i += 1
}

let encoder = JSONEncoder()
encoder.outputFormatting = []

for file in files {
    if let page = recognize(path: file, level: level, correction: correction,
                            minHeight: minHeight, languages: languages) {
        if let data = try? encoder.encode(page), let line = String(data: data, encoding: .utf8) {
            print(line)
            fflush(stdout)
        }
    } else {
        let err = PageErr(ok: false, file: file, error: "unreadable image or recognition failed")
        if let data = try? encoder.encode(err), let line = String(data: data, encoding: .utf8) {
            print(line)
            fflush(stdout)
        }
    }
}
