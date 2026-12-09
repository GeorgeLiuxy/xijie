package app.elysium.figma.dev;

final class StorePlugins {
    static void register(MainActivity host) {
        host.registerPlugin(PlayCatalogPlugin.class);
    }
}
