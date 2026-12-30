#if targetEnvironment(simulator)
import AVFAudio
import XCTest
@testable import App

final class CallOutputTests: XCTestCase {
    func testOnlyPhoneSpeakerAndReceiverCanSwitch() {
        for (port, name) in [(AVAudioSession.Port.builtInReceiver, "receiver"), (.builtInSpeaker, "speaker")] {
            let phone = CallAudioPlugin.route(outputs: [port], phone: true)
            XCTAssertEqual(phone["route"] as? String, name)
            XCTAssertEqual(phone["switchable"] as? Bool, true)
            XCTAssertEqual(CallAudioPlugin.route(outputs: [port], phone: false)["switchable"] as? Bool, false)
        }
        for outputs: [AVAudioSession.Port] in [[], [.headphones], [.bluetoothHFP], [.bluetoothA2DP],
                                               [.builtInSpeaker, .headphones], [.carAudio], [.airPlay]] {
            let route = CallAudioPlugin.route(outputs: outputs, phone: true)
            XCTAssertEqual(route["route"] as? String, "external")
            XCTAssertEqual(route["switchable"] as? Bool, false)
        }
    }
}
#endif
