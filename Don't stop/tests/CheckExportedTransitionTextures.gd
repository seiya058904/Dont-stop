extends SceneTree
## Run from the export directory, outside the source project's res://.

const PATTERNS := [
	"circle", "curtains", "diagonal", "horizontal",
	"radial", "scribbles", "squares", "vertical",
]


func _initialize() -> void:
	var args := OS.get_cmdline_user_args()
	if args.size() != 1 or not ProjectSettings.load_resource_pack(args[0]):
		push_error("Expected one loadable export PCK")
		quit(1)
		return

	var missing := PackedStringArray()
	for pattern in PATTERNS:
		var path := "res://addons/scene_manager/shader_patterns/%s.png" % pattern
		var texture := ResourceLoader.load(path, "Texture2D") as Texture2D
		if texture == null or texture.get_width() <= 0 or texture.get_height() <= 0:
			missing.append(pattern)
	if not missing.is_empty():
		push_error("Export is missing usable transition textures: " + ", ".join(missing))
		quit(1)
		return

	print("PASS export transition textures: %d" % PATTERNS.size())
	quit()
