package app.elysium.figma.dev;

import com.getcapacitor.Bridge;

/** Service builds and the default USB host have no bundled-preview bridges. */
final class PreviewPlugins {
    static void register(MainActivity host) {}
    static void connect(Bridge bridge) {}
}
