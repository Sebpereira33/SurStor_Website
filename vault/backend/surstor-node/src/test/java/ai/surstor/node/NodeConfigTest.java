package ai.surstor.node;

import static org.junit.jupiter.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.Path;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class NodeConfigTest {

    @TempDir
    Path tempDir;

    @Test
    void existingLocalConfigKeepsDerivedUrlAndLoopbackBinding() throws Exception {
        Path file = tempDir.resolve("surstor.toml");
        Files.writeString(file, "[node]\nport = 9000\n");

        NodeConfig cfg = NodeConfig.load(file);

        assertEquals("127.0.0.1", cfg.bindAddress());
        assertEquals("localhost", cfg.hostname());
        assertNull(cfg.baseUrl(), "Covia must derive the URL from the effective port");
        assertEquals(9000, cfg.port());
    }

    @Test
    void publicAddressDoesNotWidenListenerAndSurvivesRewrite() throws Exception {
        Path file = tempDir.resolve("surstor.toml");
        Files.writeString(file, """
            [node]
            hostname = "surstor.example.com"
            base_url = "https://surstor.example.com"
            """);

        NodeConfig.load(file).save();
        NodeConfig cfg = NodeConfig.load(file);

        assertEquals("127.0.0.1", cfg.bindAddress());
        assertEquals("surstor.example.com", cfg.hostname());
        assertEquals("https://surstor.example.com", cfg.baseUrl());
    }
}
