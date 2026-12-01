package app

// The other eight drawn skins (skin-look.ts · LOOKS, from sakura on).
func init() {
	skinLooks["sakura"] = skinLook{
		Light:   &skinPal{Dark: false, Paper: "#fbf2f0", Paper2: "#f6e7e4", Card: "#fff9f7", Sheet: "#fffbfa", Ink: "#2e1c23", Ink2: "#5c4049", Mute: "#8a6c75", Faint: "#dcc2c8", Signal: "#de4358", Good: "#3a9a6c", Warn: "#d18a24", Blue: "#6c7fd8", AI: "#a468d6", Media: "#e45a8a", Dev: "#35a6a1"},
		Dark:    &skinPal{Dark: true, Paper: "#1e1419", Paper2: "#24181e", Card: "#2a1c23", Sheet: "#302029", Ink: "#f8e9ee", Ink2: "#dcc3cc", Mute: "#ad939e", Faint: "#56404a", Signal: "#ff6b7f", Good: "#5fd39a", Warn: "#f2b04a", Blue: "#8e9cff", AI: "#c792ff", Media: "#ff7fae", Dev: "#4fd1c9"},
		Display: faceRounded,
		Texture: func(p skinPal) []skinLayer {
			return []skinLayer{skinPetals(p.Media), skinGlowAt("92%", "2%", "55vmax", p.Media, skinPickN(p.Dark, 0.1, 0.14))}
		},
	}
	skinLooks["shanshui"] = skinLook{
		Light:   &skinPal{Dark: false, Paper: "#f1eee4", Paper2: "#e9e5d9", Card: "#f7f5ed", Sheet: "#faf8f1", Ink: "#1a1a18", Ink2: "#3d3d39", Mute: "#6f6d65", Faint: "#c2bfb3", Signal: "#c8372d", Good: "#3f8468", Warn: "#a67c1a", Blue: "#3a5f8a", AI: "#6f5a8c", Media: "#b5495b", Dev: "#3f8f7a"},
		Dark:    &skinPal{Dark: true, Paper: "#121413", Paper2: "#171918", Card: "#1b1d1c", Sheet: "#202322", Ink: "#ebe8de", Ink2: "#c8c5ba", Mute: "#94938a", Faint: "#454743", Signal: "#e85a4c", Good: "#6dbb99", Warn: "#d9ad4c", Blue: "#7fa3d1", AI: "#a995cc", Media: "#e0808f", Dev: "#6fc4ad"},
		Display: faceSongti,
		Texture: func(p skinPal) []skinLayer { return []skinLayer{skinHills(p.Ink, p.Dark), skinFibres(p.Ink)} },
	}
	skinLooks["celadon"] = skinLook{
		Light:   &skinPal{Dark: false, Paper: "#e8efe8", Paper2: "#dee7de", Card: "#f1f6f0", Sheet: "#f6faf5", Ink: "#14231d", Ink2: "#33483f", Mute: "#5d7368", Faint: "#b3c4b8", Signal: "#c4452f", Good: "#2f8a5c", Warn: "#b9801a", Blue: "#2f6f9e", AI: "#7a5aa8", Media: "#c4567a", Dev: "#1f8f86"},
		Dark:    &skinPal{Dark: true, Paper: "#0f1a17", Paper2: "#13201c", Card: "#172621", Sheet: "#1b2c26", Ink: "#e4f0e9", Ink2: "#bcd0c5", Mute: "#8aa396", Faint: "#3b5148", Signal: "#f0705a", Good: "#5fcf98", Warn: "#e6b04e", Blue: "#6fb0dc", AI: "#b094dc", Media: "#ee88a8", Dev: "#4fd0c2"},
		Display: faceSerif,
		Texture: func(p skinPal) []skinLayer {
			return []skinLayer{
				skinCrackle(p.Ink),
				skinGlowAt("12%", "0%", "65vmax", skinPick(p.Dark, "#7fe0c0", "#ffffff"), skinPickN(p.Dark, 0.08, 0.45)),
				skinVignette(skinPick(p.Dark, "#020806", "#3f9478"), skinPickN(p.Dark, 0.45, 0.16)),
			}
		},
	}
	skinLooks["dunhuang"] = skinLook{
		Light:   &skinPal{Dark: false, Paper: "#ead9bb", Paper2: "#e2cfae", Card: "#f1e3c8", Sheet: "#f5e9d2", Ink: "#2a1a12", Ink2: "#4d3526", Mute: "#735a44", Faint: "#c4ad8a", Signal: "#b8321f", Good: "#2f7a5e", Warn: "#b0700c", Blue: "#24528f", AI: "#7a4a8a", Media: "#c2513a", Dev: "#1f7f72"},
		Dark:    &skinPal{Dark: true, Paper: "#1c1410", Paper2: "#231914", Card: "#291d17", Sheet: "#30231b", Ink: "#f0dfc0", Ink2: "#d2bd99", Mute: "#a68f76", Faint: "#54433a", Signal: "#e8604a", Good: "#5fbf9c", Warn: "#e6aa48", Blue: "#6f9be0", AI: "#b98acb", Media: "#ee7a62", Dev: "#4fc4b0"},
		Display: faceSerif,
		Texture: func(p skinPal) []skinLayer {
			warm := skinPick(p.Dark, "#8a5a2e", "#fff6dc")
			a := skinPickN(p.Dark, 0.07, 0.16)
			return []skinLayer{
				skinSpecks(p.Ink, skinPickN(p.Dark, 0.05, 0.08), 110, 220),
				skinGlowAt("22%", "30%", "18vmax", warm, a),
				skinGlowAt("70%", "62%", "22vmax", warm, a),
				skinGlowAt("100%", "100%", "50vmax", p.Blue, 0.07),
				skinGlowAt("0%", "0%", "45vmax", p.Signal, 0.06),
				skinVignette("#4a2a10", skinPickN(p.Dark, 0.32, 0.16)),
			}
		},
	}
	skinLooks["dusk"] = skinLook{
		Dark:    &skinPal{Dark: true, Paper: "#15132b", Paper2: "#1a1733", Card: "#1f1b3a", Sheet: "#252043", Ink: "#f7efe9", Ink2: "#d6c9cf", Mute: "#a597b3", Faint: "#453c63", Signal: "#ff6b6b", Good: "#7fe0b0", Warn: "#ffc66b", Blue: "#8fb0ff", AI: "#c9a0ff", Media: "#ff8fb0", Dev: "#6fe0d0"},
		Display: faceSerif,
		Texture: func(p skinPal) []skinLayer {
			stars := skinStars(p.Ink, 90, 1600, 700)
			stars.Size = "100% 60%"
			return []skinLayer{
				stars,
				skinGlowAt("30%", "112%", "58vmax", "#ffb060", 0.22),
				skinGlowAt("85%", "0%", "42vmax", "#5a6bff", 0.1),
				{Image: "linear-gradient(to bottom, rgba(255, 95, 143, 0) 35%, rgba(255, 95, 143, 0.1) 75%, rgba(255, 176, 96, 0.2) 100%)"},
			}
		},
	}
	skinLooks["aurora"] = skinLook{
		Dark:    &skinPal{Dark: true, Paper: "#0a1220", Paper2: "#0e1828", Card: "#111d30", Sheet: "#152338", Ink: "#e8f1fb", Ink2: "#bccbdf", Mute: "#8399b5", Faint: "#2f405a", Signal: "#ff6b7a", Good: "#5ff0b0", Warn: "#ffcf6b", Blue: "#6cb6ff", AI: "#b79cff", Media: "#ff8fc0", Dev: "#4ff0d0"},
		Display: faceDin, Glow: "rgba(95, 240, 176, 0.28)",
		Texture: func(p skinPal) []skinLayer {
			return []skinLayer{skinCurtains([]string{p.Good, p.Dev, p.AI}), skinStars(p.Ink, 120, 1600, 700), skinVignette("#02060c", 0.4)}
		},
	}
	skinLooks["obsidian"] = skinLook{
		Dark:    &skinPal{Dark: true, Paper: "#050505", Paper2: "#0a0a0a", Card: "#0f0f0e", Sheet: "#151514", Ink: "#f5f5f2", Ink2: "#c9c9c4", Mute: "#8f8f8a", Faint: "#3a3a37", Signal: "#ff4d3d", Good: "#3ddc84", Warn: "#ffb020", Blue: "#5b9dff", AI: "#b18cff", Media: "#ff6fa0", Dev: "#2ad4d4"},
		Display: faceDin,
		Texture: func(skinPal) []skinLayer {
			return []skinLayer{skinFacets(), skinGlowAt("4%", "104%", "44vmax", "#ff7a1a", 0.15)}
		},
	}
	skinLooks["riso"] = skinLook{
		Light:   &skinPal{Dark: false, Paper: "#f4efe3", Paper2: "#ebe5d6", Card: "#faf6ec", Sheet: "#fdfaf2", Ink: "#1b2466", Ink2: "#3a4388", Mute: "#5c6394", Faint: "#c3c6da", Signal: "#f0425a", Good: "#1f9d6b", Warn: "#d99200", Blue: "#2b46d6", AI: "#8a3fd1", Media: "#ff48a0", Dev: "#00a39a"},
		Display: faceFutura,
		Texture: func(p skinPal) []skinLayer {
			return []skinLayer{skinHalftone(p.Media, 0.26, "right"), skinHalftone(p.Blue, 0.2, "left")}
		},
	}
}
