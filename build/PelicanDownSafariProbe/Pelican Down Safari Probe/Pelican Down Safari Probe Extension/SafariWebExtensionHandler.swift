//
//  SafariWebExtensionHandler.swift
//  Pelican Down Safari Probe Extension
//
//  Created by Abderrazzaq LAANAOUI on 12/7/26.
//

import AppKit
import Darwin
import Foundation
import SafariServices
import os.log

final class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling, Sendable {

    private let logger = Logger(subsystem: "io.github.myominnoo.pelican-down.safari", category: "NativeHandler")
    private let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 4.0
        config.timeoutIntervalForResource = 5.0
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: config)
    }()

    func beginRequest(with context: NSExtensionContext) {
        let request = context.inputItems.first as? NSExtensionItem

        let profile: UUID?
        if #available(iOS 17.0, macOS 14.0, *) {
            profile = request?.userInfo?[SFExtensionProfileKey] as? UUID
        } else {
            profile = request?.userInfo?["profile"] as? UUID
        }

        let rawMessage: Any?
        if #available(iOS 15.0, macOS 11.0, *) {
            rawMessage = request?.userInfo?[SFExtensionMessageKey]
        } else {
            rawMessage = request?.userInfo?["message"]
        }

        logger.debug("Received native message (profile: \(profile?.uuidString ?? "none", privacy: .public))")

        guard let payload = rawMessage as? [String: Any],
              let rawCommand = payload["command"] as? String else {
            complete(context, with: [
                "ok": false,
                "code": "invalid_request",
                "error": "Expected a dictionary message with a 'command' string."
            ])
            return
        }

        let command = rawCommand.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()

        switch command {
        case "echo":
            complete(context, with: ["echo": payload])
        case "ping":
            handlePing(context: context)
        case "wake":
            handleWake(context: context)
        case "add":
            handleAdd(payload: payload, context: context)
        case "video":
            handleVideo(payload: payload, context: context)
        case "settoken":
            handleSetToken(payload: payload, context: context)
        default:
            complete(context, with: [
                "ok": false,
                "code": "unknown_command",
                "error": "Unsupported command: \(command)"
            ])
        }
    }

    // MARK: - Command Handlers

    private func handleSetToken(payload: [String: Any], context: NSExtensionContext) {
        let rawToken = (payload["token"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard isValidToken(rawToken) else {
            complete(context, with: [
                "ok": false,
                "code": "token_invalid",
                "error": "Token must be a non-empty single-line string (from ~/Library/Application Support/Pelican Down/token)."
            ])
            return
        }

        UserDefaults.standard.set(rawToken, forKey: "pelicanDownToken")
        complete(context, with: [
            "ok": true,
            "tokenStatus": "loaded"
        ])
    }

    private func handlePing(context: NSExtensionContext) {
        nonisolated(unsafe) let extensionContext = context
        performPing { result in
            self.complete(extensionContext, with: result)
        }
    }

    private func handleWake(context: NSExtensionContext) {
        nonisolated(unsafe) let extensionContext = context
        performPing { initialResult in
            if (initialResult["running"] as? Bool) == true {
                self.complete(extensionContext, with: initialResult)
                return
            }

            guard let appURL = self.pelicanDownAppURL() else {
                self.complete(extensionContext, with: [
                    "ok": false,
                    "running": false,
                    "authorized": false,
                    "tokenStatus": initialResult["tokenStatus"] ?? "missing",
                    "code": "app_not_installed",
                    "error": "Pelican Down did not start because Pelican Down.app was not found. Open Pelican Down, then try again."
                ])
                return
            }

            let config = NSWorkspace.OpenConfiguration()
            config.activates = false
            config.hides = true
            config.arguments = ["/tray"]

            NSWorkspace.shared.openApplication(at: appURL, configuration: config) { _, launchError in
                if let launchError {
                    self.complete(extensionContext, with: [
                        "ok": false,
                        "running": false,
                        "authorized": false,
                        "code": "launch_failed",
                        "error": "Could not start Pelican Down: \(launchError.localizedDescription)"
                    ])
                    return
                }
                self.pollUntilRunning(attemptsRemaining: 32, context: extensionContext)
            }
        }
    }

    private func pollUntilRunning(attemptsRemaining: Int, context: NSExtensionContext) {
        nonisolated(unsafe) let extensionContext = context
        performPing { result in
            if (result["running"] as? Bool) == true || attemptsRemaining <= 0 {
                self.complete(extensionContext, with: result)
                return
            }
            DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + 0.25) {
                self.pollUntilRunning(attemptsRemaining: attemptsRemaining - 1, context: extensionContext)
            }
        }
    }

    private func pelicanDownAppURL() -> URL? {
        if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "io.github.myominnoo.pelican-down") {
            return url
        }
        let homePath = realHomePath()
        let candidates = [
            URL(fileURLWithPath: "/Applications/Pelican Down.app", isDirectory: true),
            URL(fileURLWithPath: homePath, isDirectory: true)
                .appendingPathComponent("Applications", isDirectory: true)
                .appendingPathComponent("Pelican Down.app", isDirectory: true)
        ]
        return candidates.first { FileManager.default.fileExists(atPath: $0.path) }
    }

    private func performPing(completion: @escaping @Sendable ([String: Any]) -> Void) {
        let tokenResult = loadToken()
        guard let url = serverURL(path: "/ping") else {
            completion([
                "ok": false,
                "running": false,
                "code": "invalid_server_url",
                "error": "Failed to construct Pelican Down server URL."
            ])
            return
        }

        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.timeoutInterval = 3.0
        request.setValue("safari", forHTTPHeaderField: "X-Pelican-Down-Client")
        if case .loaded(let token) = tokenResult {
            request.setValue(token, forHTTPHeaderField: "X-Token")
        }

        session.dataTask(with: request) { [weak self] data, response, error in
            guard let self else {
                completion([
                    "ok": false,
                    "running": false,
                    "code": "handler_deallocated",
                    "error": "Native extension handler ended unexpectedly."
                ])
                return
            }

            if let error {
                let mapped = self.mapNetworkError(error)
                completion([
                    "ok": false,
                    "running": false,
                    "authorized": false,
                    "tokenStatus": tokenResult.statusString,
                    "code": mapped.code,
                    "error": mapped.message
                ])
                return
            }

            guard let http = response as? HTTPURLResponse,
                  let data,
                  let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                  http.statusCode == 200,
                  (json["app"] as? String) == "pelican-down-ok" else {
                let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                completion([
                    "ok": false,
                    "running": false,
                    "authorized": false,
                    "tokenStatus": tokenResult.statusString,
                    "code": "unexpected_response",
                    "error": "Unexpected response from Pelican Down (HTTP \(status))."
                ])
                return
            }

            let authorized = (json["authorized"] as? Bool) ?? false
            var result: [String: Any] = [
                "ok": true,
                "running": true,
                "authorized": authorized,
                "tokenStatus": tokenResult.statusString,
                "app": json
            ]
            if !authorized {
                result["code"] = tokenResult.failureCode ?? "unauthorized"
                result["error"] = tokenResult.failureMessage
                    ?? "Pelican Down is running, but did not authorize the Safari token (rebuild/restart Pelican Down with Safari authorization if needed)."
            }
            completion(result)
        }.resume()
    }

    private func handleAdd(payload: [String: Any], context: NSExtensionContext) {
        let validation = validateAddPayload(payload)
        let validatedBody: [String: Any]
        switch validation {
        case .success(let body):
            validatedBody = body
        case .failure(let error):
            complete(context, with: [
                "ok": false,
                "code": "invalid_request",
                "error": error.message
            ])
            return
        }

        let tokenResult = loadToken()
        let token: String
        switch tokenResult {
        case .loaded(let value):
            token = value
        default:
            complete(context, with: [
                "ok": false,
                "code": tokenResult.failureCode ?? "token_unavailable",
                "error": tokenResult.failureMessage ?? "Could not load Pelican Down authorization token."
            ])
            return
        }

        guard let url = serverURL(path: "/add"),
              let bodyData = try? JSONSerialization.data(withJSONObject: validatedBody) else {
            complete(context, with: [
                "ok": false,
                "code": "encoding_error",
                "error": "Failed to encode download request."
            ])
            return
        }

        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = 4.0
        request.httpBody = bodyData
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(token, forHTTPHeaderField: "X-Token")
        request.setValue("safari", forHTTPHeaderField: "X-Pelican-Down-Client")

        nonisolated(unsafe) let extensionContext = context
        session.dataTask(with: request) { [weak self] data, response, error in
            guard let self else {
                extensionContext.completeRequest(returningItems: nil, completionHandler: nil)
                return
            }

            if let error {
                let mapped = self.mapNetworkError(error)
                self.complete(extensionContext, with: [
                    "ok": false,
                    "code": mapped.code,
                    "error": mapped.message
                ])
                return
            }

            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let json = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }

            if status == 200, (json?["app"] as? String) == "pelican-down-ok" {
                self.complete(extensionContext, with: [
                    "ok": true,
                    "status": status,
                    "app": json ?? ["app": "pelican-down-ok"]
                ])
                return
            }

            if status == 403 {
                self.complete(extensionContext, with: [
                    "ok": false,
                    "status": status,
                    "code": "unauthorized",
                    "error": "Pelican Down rejected the Safari authorization token (HTTP 403)."
                ])
                return
            }

            if status == 400 {
                self.complete(extensionContext, with: [
                    "ok": false,
                    "status": status,
                    "code": "invalid_request",
                    "error": "Pelican Down rejected the download URL (HTTP 400)."
                ])
                return
            }

            self.complete(extensionContext, with: [
                "ok": false,
                "status": status,
                "code": "server_error",
                "error": "Pelican Down returned HTTP \(status)."
            ])
        }.resume()
    }

    private func handleVideo(payload: [String: Any], context: NSExtensionContext) {
        let page = (payload["url"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard isValidDownloadURL(page),
              let scheme = URL(string: page)?.scheme?.lowercased(),
              scheme == "http" || scheme == "https" else {
            complete(context, with: [
                "ok": false,
                "code": "invalid_request",
                "error": "A valid http:// or https:// page URL is required."
            ])
            return
        }

        let tokenResult = loadToken()
        guard case .loaded(let token) = tokenResult else {
            complete(context, with: [
                "ok": false,
                "code": tokenResult.failureCode ?? "token_unavailable",
                "error": tokenResult.failureMessage ?? "Could not load Pelican Down authorization token."
            ])
            return
        }

        guard let url = serverURL(path: "/video"),
              let bodyData = try? JSONSerialization.data(withJSONObject: ["url": page]) else {
            complete(context, with: [
                "ok": false,
                "code": "encoding_error",
                "error": "Failed to encode the media request."
            ])
            return
        }

        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = 4.0
        request.httpBody = bodyData
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(token, forHTTPHeaderField: "X-Token")
        request.setValue("safari", forHTTPHeaderField: "X-Pelican-Down-Client")

        nonisolated(unsafe) let extensionContext = context
        session.dataTask(with: request) { [weak self] data, response, error in
            guard let self else {
                extensionContext.completeRequest(returningItems: nil, completionHandler: nil)
                return
            }

            if let error {
                let mapped = self.mapNetworkError(error)
                self.complete(extensionContext, with: [
                    "ok": false,
                    "code": mapped.code,
                    "error": mapped.message
                ])
                return
            }

            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard status == 200,
                  let data,
                  let result = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                self.complete(extensionContext, with: [
                    "ok": false,
                    "code": status == 403 ? "unauthorized" : "server_error",
                    "error": status == 403
                        ? "Pelican Down rejected the Safari authorization token (HTTP 403)."
                        : "Pelican Down returned HTTP \(status) while checking media."
                ])
                return
            }

            self.complete(extensionContext, with: [
                "ok": true,
                "result": result
            ])
        }.resume()
    }

    // MARK: - Validation

    private struct ValidationError: Error {
        let message: String
    }

    private func validateAddPayload(_ payload: [String: Any]) -> Result<[String: Any], ValidationError> {
        let rawURL = (payload["url"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let rawLinks = (payload["links"] as? [String]) ?? []

        var validURL = ""
        if !rawURL.isEmpty {
            guard isValidDownloadURL(rawURL) else {
                return .failure(ValidationError(message: "URL must be a valid http://, https://, or ftp:// link."))
            }
            validURL = rawURL
        }

        let validLinks = Array(
            rawLinks
                .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                .filter { isValidDownloadURL($0) }
                .prefix(2000)
        )

        if validURL.isEmpty && validLinks.isEmpty {
            return .failure(ValidationError(message: "A valid http://, https://, or ftp:// URL is required."))
        }

        let rawReferer = (payload["referer"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let validReferer = (!rawReferer.isEmpty && isValidDownloadURL(rawReferer)) ? rawReferer : ""

        let filename = sanitizeSingleLine(payload["filename"] as? String, maxLength: 255)
        let ua = sanitizeSingleLine(payload["ua"] as? String, maxLength: 512)
        let cookies = sanitizeSingleLine(payload["cookies"] as? String, maxLength: 16_384)

        return .success([
            "url": validURL,
            "referer": validReferer,
            "filename": filename,
            "ua": ua,
            "cookies": cookies,
            "links": validLinks
        ])
    }

    private func isValidDownloadURL(_ candidate: String) -> Bool {
        guard !candidate.isEmpty,
              !candidate.contains(where: { $0.isWhitespace || $0.isNewline }),
              let parsed = URL(string: candidate),
              let scheme = parsed.scheme?.lowercased(),
              scheme == "http" || scheme == "https" || scheme == "ftp",
              let host = parsed.host,
              !host.isEmpty else {
            return false
        }
        return true
    }

    private func sanitizeSingleLine(_ value: String?, maxLength: Int) -> String {
        guard let value else { return "" }
        let scalars = value.unicodeScalars.filter { scalar in
            scalar.value >= 0x20 && scalar.value != 0x7F
        }
        let cleaned = String(String.UnicodeScalarView(scalars)).trimmingCharacters(in: .whitespacesAndNewlines)
        if cleaned.count <= maxLength {
            return cleaned
        }
        return String(cleaned.prefix(maxLength))
    }

    // MARK: - Token & Server Discovery

    private enum TokenResult {
        case loaded(String)
        case missing
        case sandboxDenied
        case invalid

        var statusString: String {
            switch self {
            case .loaded: return "loaded"
            case .missing: return "missing"
            case .sandboxDenied: return "sandbox_denied"
            case .invalid: return "invalid"
            }
        }

        var failureCode: String? {
            switch self {
            case .loaded: return nil
            case .missing: return "token_missing"
            case .sandboxDenied: return "sandbox_token_denied"
            case .invalid: return "token_invalid"
            }
        }

        var failureMessage: String? {
            switch self {
            case .loaded:
                return nil
            case .missing:
                return "Pelican Down token file was not found. Open Pelican Down once so it creates its local token."
            case .sandboxDenied:
                return "App Sandbox blocked reading ~/Library/Application Support/Pelican Down/token."
            case .invalid:
                return "Pelican Down token file is empty or malformed."
            }
        }
    }

    private func serverURL(path: String) -> URL? {
        let envPort = ProcessInfo.processInfo.environment["PELICAN_DOWN_PORT"].flatMap(UInt16.init)
        let port = envPort ?? 41777
        return URL(string: "http://127.0.0.1:\(port)\(path)")
    }

    private func loadToken() -> TokenResult {
        if let envToken = ProcessInfo.processInfo.environment["PELICAN_DOWN_TOKEN"],
           isValidToken(envToken) {
            return .loaded(envToken.trimmingCharacters(in: .whitespacesAndNewlines))
        }

        if let storedToken = UserDefaults.standard.string(forKey: "pelicanDownToken"),
           isValidToken(storedToken) {
            return .loaded(storedToken.trimmingCharacters(in: .whitespacesAndNewlines))
        }

        let candidates = tokenCandidateURLs()
        var sawPermissionError = false
        var sawInvalidFile = false

        for fileURL in candidates {
            do {
                let raw = try String(contentsOf: fileURL, encoding: .utf8)
                let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
                if isValidToken(trimmed) {
                    return .loaded(trimmed)
                }
                sawInvalidFile = true
            } catch let error as NSError {
                if error.domain == NSCocoaErrorDomain && error.code == NSFileReadNoPermissionError {
                    sawPermissionError = true
                } else if error.domain == NSPOSIXErrorDomain && (error.code == Int(EPERM) || error.code == Int(EACCES)) {
                    sawPermissionError = true
                }
            }
        }

        if sawPermissionError {
            return .sandboxDenied
        }
        if sawInvalidFile {
            return .invalid
        }
        return .missing
    }

    private func isValidToken(_ token: String) -> Bool {
        let trimmed = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.count <= 128 else {
            return false
        }
        return !trimmed.contains(where: { $0.isWhitespace || $0.isNewline })
    }

    private func tokenCandidateURLs() -> [URL] {
        var dirs: [URL] = []

        if let customHome = ProcessInfo.processInfo.environment["PELICAN_DOWN_HOME"], !customHome.isEmpty {
            dirs.append(URL(fileURLWithPath: customHome, isDirectory: true))
        }

        let homePath = realHomePath()

        let appSupport = URL(fileURLWithPath: homePath, isDirectory: true)
            .appendingPathComponent("Library", isDirectory: true)
            .appendingPathComponent("Application Support", isDirectory: true)

        dirs.append(appSupport.appendingPathComponent("Pelican Down", isDirectory: true))
        dirs.append(appSupport.appendingPathComponent("ParallelDownloadManager", isDirectory: true))

        return dirs.map { $0.appendingPathComponent("token", isDirectory: false) }
    }

    private func realHomePath() -> String {
        if let pw = getpwuid(getuid()), let dir = pw.pointee.pw_dir {
            return String(cString: dir)
        }
        return NSHomeDirectory()
    }

    // MARK: - Error Mapping & Completion

    private func mapNetworkError(_ error: Error) -> (code: String, message: String) {
        let nsError = error as NSError
        if containsPermissionDenied(nsError) {
            return (
                "sandbox_network_denied",
                "App Sandbox blocked connecting to 127.0.0.1:41777. Enable Outgoing Connections (Client) in Signing & Capabilities."
            )
        }
        if nsError.domain == NSURLErrorDomain {
            switch nsError.code {
            case NSURLErrorCannotConnectToHost, NSURLErrorTimedOut:
                return (
                    "app_closed",
                    "Could not reach Pelican Down on 127.0.0.1:41777. Make sure Pelican Down is running."
                )
            case NSURLErrorAppTransportSecurityRequiresSecureConnection:
                return (
                    "ats_blocked",
                    "App Transport Security blocked the local HTTP request to 127.0.0.1:41777."
                )
            default:
                break
            }
        }
        return ("network_error", nsError.localizedDescription)
    }

    private func containsPermissionDenied(_ error: NSError, depth: Int = 0) -> Bool {
        if depth > 6 {
            return false
        }
        if error.domain == NSPOSIXErrorDomain && (error.code == Int(EPERM) || error.code == Int(EACCES)) {
            return true
        }
        if let underlying = error.userInfo[NSUnderlyingErrorKey] as? NSError,
           containsPermissionDenied(underlying, depth: depth + 1) {
            return true
        }
        if let underlyingErrors = error.userInfo["NSMultipleUnderlyingErrorsKey"] as? [NSError],
           underlyingErrors.contains(where: { containsPermissionDenied($0, depth: depth + 1) }) {
            return true
        }
        return false
    }

    private func complete(_ context: NSExtensionContext, with payload: [String: Any]) {
        let response = NSExtensionItem()
        if #available(iOS 15.0, macOS 11.0, *) {
            response.userInfo = [SFExtensionMessageKey: payload]
        } else {
            response.userInfo = ["message": payload]
        }
        context.completeRequest(returningItems: [response], completionHandler: nil)
    }
}
