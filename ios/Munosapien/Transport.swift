import Foundation
import Security

enum Endpoint {
    static let base: URL = {
        if let configured = Bundle.main.object(forInfoDictionaryKey: "MunoOrigin") as? String, !configured.isEmpty {
            guard let url = URL(string: configured), url.scheme == "https", url.host != nil,
                url.path.isEmpty || url.path == "/", url.user == nil, url.password == nil,
                url.query == nil, url.fragment == nil
            else { preconditionFailure("MUNO_ORIGIN must be an HTTPS origin without a path") }
            return url
        }
        #if DEBUG
            return URL(string: "http://127.0.0.1:3815")!
        #else
            return URL(string: "https://munosapien.com")!
        #endif
    }()

    static func image(_ city: String) -> URL { base.appendingPathComponent("cities/\(city).webp") }
}

enum Vault {
    private static let service = Bundle.main.bundleIdentifier ?? "com.munosapien.ios"
    private static func query(_ name: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
            kSecAttrAccount as String: name,
        ]
    }
    static func read(_ name: String) -> String? {
        var request = query(name)
        request[kSecReturnData as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(request as CFDictionary, &item) == errSecSuccess, let data = item as? Data else {
            return nil
        }
        return String(data: data, encoding: .utf8)
    }
    static func save(_ name: String, _ text: String?) throws {
        var record = query(name)
        guard let text, !text.isEmpty else {
            SecItemDelete(record as CFDictionary)
            return
        }
        let fields: [String: Any] = [
            kSecValueData as String: Data(text.utf8),
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        ]
        let result = SecItemUpdate(record as CFDictionary, fields as CFDictionary)
        if result == errSecItemNotFound {
            record.merge(fields) { _, new in new }
            if SecItemAdd(record as CFDictionary, nil) == errSecSuccess { return }
        }
        guard result == errSecSuccess else { throw ClientError("Защищённое хранилище недоступно") }
    }
}

struct ClientError: LocalizedError {
    let code: Int
    let message: String
    var errorDescription: String? { message }
    init(_ message: String, code: Int = 0) {
        self.code = code
        self.message = message
    }
}

final class Client {
    private let session: URLSession
    private(set) var token = Vault.read("session")

    init() {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.httpCookieStorage = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 16
        session = URLSession(configuration: configuration)
    }

    func signIn(_ value: String?) throws {
        try Vault.save("session", value)
        token = value
    }

    private func request(_ path: String, method: String = "GET") throws -> URLRequest {
        guard path.hasPrefix("/"), let url = URL(string: Endpoint.base.absoluteString + "/api" + path) else {
            throw ClientError("Не удалось открыть запрос")
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("native", forHTTPHeaderField: "X-Muno-Client")
        request.setValue("ios", forHTTPHeaderField: "X-Muno")
        if let token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        return request
    }

    private func run(_ request: URLRequest) async throws -> Data {
        let (data, reply) = try await session.data(for: request)
        try Task.checkCancellation()
        guard let response = reply as? HTTPURLResponse else { throw ClientError("Сервис недоступен") }
        guard (200...299).contains(response.statusCode) else {
            let error = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            throw ClientError(error?["error"] as? String ?? "Сервис недоступен", code: response.statusCode)
        }
        return data
    }

    private func decode<T: Decodable>(_ data: Data) throws -> T {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        return try decoder.decode(T.self, from: data)
    }

    func get<T: Decodable>(_ path: String) async throws -> T {
        let data = try await run(request(path))
        return try decode(data)
    }

    func post<T: Decodable>(_ path: String, _ fields: [String: Any] = [:], method: String = "POST") async throws -> T {
        var call = try request(path, method: method)
        call.setValue("application/json", forHTTPHeaderField: "Content-Type")
        call.httpBody = try JSONSerialization.data(withJSONObject: fields)
        let data = try await run(call)
        return try decode(data)
    }

    func send(_ path: String, _ fields: [String: Any] = [:], method: String = "POST") async throws {
        let _: ResponseOK = try await post(path, fields, method: method)
    }

    func save(_ work: Work) async throws {
        let encoder = JSONEncoder()
        encoder.keyEncodingStrategy = .convertToSnakeCase
        var call = try request("/provider", method: "POST")
        call.setValue("application/json", forHTTPHeaderField: "Content-Type")
        call.httpBody = try encoder.encode(work)
        _ = try await run(call)
    }

    func picture(_ id: String) async throws -> Data { try await run(request("/orders/\(id)/frame")) }

    func share(_ id: String, jpeg: Data) async throws {
        let boundary = UUID().uuidString
        var call = try request("/orders/\(id)/frame", method: "POST")
        call.setValue("multipart/form-data; boundary=" + boundary, forHTTPHeaderField: "Content-Type")
        var data = Data(
            "--\(boundary)\r\nContent-Disposition: form-data; name=\"image\"; filename=\"frame.jpg\"\r\nContent-Type: image/jpeg\r\n\r\n"
                .utf8)
        data.append(jpeg)
        data.append(Data("\r\n--\(boundary)--\r\n".utf8))
        call.httpBody = data
        _ = try await run(call)
    }

    func socket() throws -> URLSessionWebSocketTask {
        var call = try request("/ws")
        guard var url = URLComponents(url: Endpoint.base, resolvingAgainstBaseURL: false) else {
            throw ClientError("Сервер недоступен")
        }
        url.scheme = url.scheme == "https" ? "wss" : "ws"
        url.path = "/api/ws"
        call.url = url.url
        let socket = session.webSocketTask(with: call)
        socket.resume()
        return socket
    }

    deinit { session.invalidateAndCancel() }
}
