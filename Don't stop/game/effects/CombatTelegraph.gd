extends RefCounted
# Shared world-space language. Fill = footprint, advancing light = time, chevrons = direction.
#
# B批 adds a STYLE dimension: every attack family now has its own palette so the player can
# tell "what is about to happen" from colour alone, before reading the shape. Collision,
# timing and geometry are untouched - only the ink changes. `generic` is exactly the
# palette this file shipped with, so any caller that passes no style renders as before.
#
# Palette contract, asserted by tests/B1Telegraphs.gd:
#   charge      orange    dash lane with flowing arrows
#   detonate    red       shrinking ring + countdown
#   projectile  amber     muzzle/trail family
#   laser       cyan      thin warning line that brightens in the last 0.2-0.3 s
#   sweep       magenta   rotating line with the turning chevron
#   artillery   amber     ground target + timing ring
#   poison      green     area denial
#   ice         cyan      frost burst
#   shock       violet    energy band
#   summon      pale blue emerging buds
const STYLES = {
	"generic":   {"edge":Color(1,0.55,0.19),"edge_hot":Color(1,0.86,0.52),"fill":Color(0.95,0.23,0.08),"active":Color(1,0.86,0.52),"active_fill":Color(1,0.3,0.06)},
	"charge":    {"edge":Color(1,0.58,0.16),"edge_hot":Color(1,0.90,0.45),"fill":Color(0.95,0.32,0.05),"active":Color(1,0.92,0.55),"active_fill":Color(1,0.36,0.06)},
	"detonate":  {"edge":Color(1,0.30,0.28),"edge_hot":Color(1,0.72,0.62),"fill":Color(0.92,0.12,0.12),"active":Color(1,0.68,0.55),"active_fill":Color(1,0.20,0.12)},
	"projectile":{"edge":Color(1,0.70,0.22),"edge_hot":Color(1,0.94,0.62),"fill":Color(0.98,0.55,0.10),"active":Color(1,0.95,0.65),"active_fill":Color(1,0.62,0.14)},
	"laser":     {"edge":Color(0.42,0.94,1.0),"edge_hot":Color(0.88,1.0,1.0),"fill":Color(0.20,0.80,0.95),"active":Color(0.90,1.0,1.0),"active_fill":Color(0.30,0.88,1.0)},
	"sweep":     {"edge":Color(1.0,0.45,0.92),"edge_hot":Color(1.0,0.82,0.98),"fill":Color(0.90,0.22,0.78),"active":Color(1.0,0.86,0.98),"active_fill":Color(1.0,0.34,0.86)},
	"artillery": {"edge":Color(1,0.76,0.26),"edge_hot":Color(1,0.96,0.66),"fill":Color(0.95,0.58,0.10),"active":Color(1,0.96,0.70),"active_fill":Color(1,0.66,0.16)},
	"poison":    {"edge":Color(0.42,1.0,0.60),"edge_hot":Color(0.80,1.0,0.86),"fill":Color(0.14,0.62,0.32),"active":Color(0.84,1.0,0.88),"active_fill":Color(0.22,0.72,0.38)},
	"ice":       {"edge":Color(0.64,0.96,1.0),"edge_hot":Color(0.90,1.0,1.0),"fill":Color(0.28,0.66,0.86),"active":Color(0.92,1.0,1.0),"active_fill":Color(0.36,0.76,0.96)},
	"shock":     {"edge":Color(0.66,0.52,1.0),"edge_hot":Color(0.90,0.84,1.0),"fill":Color(0.44,0.28,0.94),"active":Color(0.92,0.86,1.0),"active_fill":Color(0.52,0.34,1.0)},
	"summon":    {"edge":Color(0.62,0.82,1.0),"edge_hot":Color(0.88,0.96,1.0),"fill":Color(0.30,0.50,0.86),"active":Color(0.90,0.96,1.0),"active_fill":Color(0.36,0.58,0.94)}
}

static func palette(style: String) -> Dictionary:
	return STYLES.get(style,STYLES.generic)

## Kind -> default style, so an existing caller that only names the mode still gets the
## family colour instead of the fallback orange.
static func style_for(kind: String, explicit := "") -> String:
	if explicit != "": return explicit
	match kind:
		"charge","dash": return "charge"
		"circle": return "artillery"
		"cone": return "detonate"
		"line": return "laser"
		"summon": return "summon"
	return "generic"

static func segments(radius: float, radians = TAU):
	# At the native pixel viewport this bounds chord error below half a pixel.
	return clampi(int(ceil(absf(radians)*sqrt(maxf(radius,1.0))))+1,12,64)
static func geometry(kind: String, direction: Vector2, radius: float, length: float, width: float, angle: float, sweep: float, cache: Dictionary):
	var key = [kind,direction,radius,length,width,angle,sweep]
	if cache.get("key") == key:
		if B11Probe.enabled: B11Probe.telegraph_cache_hits += 1
		return cache
	cache.clear(); cache.key = key
	if B11Probe.enabled: B11Probe.telegraph_cache_rebuilds += 1
	# Keep only the geometry the current painter can submit. Turning beams
	# invalidate this cache every tick, but never draw a cone or radius ring.
	match kind:
		"line", "charge":
			var normal := direction.orthogonal()*width
			var end := direction*length
			cache.box = PackedVector2Array([-normal,end-normal,end+normal,normal])
			cache.sides = PackedVector2Array([-normal,end-normal,normal,end+normal])
			if sweep != 0.0:
				var count: int = segments(length,sweep)
				var sector := PackedVector2Array()
				sector.resize(count+1)
				for i in count: sector[i+1] = direction.rotated(sweep*i/float(count-1))*length
				cache.sector = sector
		"cone":
			var count: int = segments(radius,angle*2)
			var cone := PackedVector2Array()
			cone.resize(count+1)
			for i in count: cone[i+1] = direction.rotated(lerpf(-angle,angle,i/float(count-1)))*radius
			cache.cone = cone
			cone.append(Vector2.ZERO)
			cache.cone_edge = cone
		_:
			var count: int = segments(radius)
			var ring := PackedVector2Array()
			ring.resize(count)
			for i in count: ring[i] = Vector2.RIGHT.rotated(TAU*i/float(count-1))*radius
			cache.ring = ring
	return cache

static var _marks := _make_marks()

static func _make_marks() -> PackedVector2Array:
	var marks := PackedVector2Array()
	for i in 4:
		var direction := Vector2.RIGHT.rotated(i*PI/2)
		marks.append(direction*4)
		marks.append(direction*9)
	return marks

static func paint(canvas: Node2D, kind: String, direction: Vector2, radius: float, length: float, width: float, angle: float, progress: float, active: bool, sweep = 0.0, cache: Dictionary = {}, detail = true, style := "generic"):
	## B11.2 test-only: `iso_td_decor` drops the DECORATIVE ink only - the charge arrows, the cone's
	## aim dash, the sweep preview, the summon buds, the poison wobble and bubbles, the detonate
	## blink and the generic cross marks. The footprint fill, the contrast edges, the beam/cone
	## outline, the warning line and both countdown arcs stay, because those are the contract ("the
	## player must be able to read and dodge the attack"). Nothing about timing, geometry or damage
	## is in this function, so switching it off cannot change what the attack does.
	##
	## TWO tiers, and the split is load-bearing:
	##   `decor`      - passes this painter has ALWAYS drawn, whatever the caller passed for
	##                  `detail`. `detail` must not appear in this condition. It did for one
	##                  revision, which silently added "and under load" to six passes the previous
	##                  build drew at every load - a readability reduction nobody asked for, on a
	##                  path (>32 live footprints) the measured profiles never reach, which is
	##                  exactly the kind of change that hides from a benchmark.
	##   `detail_ink` - the one pass the caller's `detail` already gated (the origin halo).
	var decor: bool = not B11Probe.iso_td_decor
	var detail_ink: bool = detail and decor
	var t0 := 0
	if B11Probe.enabled:
		B11Probe.telegraph_draws += 1
		t0 = Time.get_ticks_usec()
	var shape = geometry(kind,direction,radius,length,width,angle,sweep,cache)
	var ink = palette(style_for(kind,style))
	var p = clampf(progress,0,1)
	# A continuous tightening cue has a readable direction in time. No late strobe.
	var pulse = p*p*(3.0-2.0*p)
	var edge = Color(ink.edge.r,ink.edge.g,ink.edge.b,0.72+0.26*pulse)
	var fill = Color(ink.fill.r,ink.fill.g,ink.fill.b,0.09+0.13*p)
	# The warning is not static: as the timer runs out the ink shifts toward `edge_hot`, so
	# "nearly now" is legible without reading a number.
	if p > 0.62:
		edge = edge.lerp(ink.edge_hot,(p-0.62)/0.38*0.75)
	if active: edge = Color(ink.active.r,ink.active.g,ink.active.b,0.95); fill = Color(ink.active_fill.r,ink.active_fill.g,ink.active_fill.b,0.3)
	if kind in ["line","charge"]:
		var normal = direction.orthogonal()*width
		canvas.draw_colored_polygon(shape.box,fill)
		canvas.draw_multiline(shape.sides,Color(0.06,0.05,0.09,0.65),3,true)
		canvas.draw_multiline(shape.sides,edge,1.1+0.6*pulse,true)
		if kind == "charge":
			# Only the arrow pass is switchable. `detail` is unchanged as a gate, so a caller that
			# already asked for the reduced form keeps exactly what it had.
			if decor:
				var arrows = PackedVector2Array()
				for i in int(length/26.0):
					var point = direction*fposmod(i*26.0+p*52.0,length)
					arrows.append_array(PackedVector2Array([point-direction*5-normal*0.42,point,point,point-direction*5+normal*0.42]))
				if not arrows.is_empty(): canvas.draw_multiline(arrows,Color(ink.edge_hot.r,ink.edge_hot.g,ink.edge_hot.b,0.28+0.45*p),1.3,true)
		else:
			# Beam language: a thin line while warning, and a hard brightness step in the
			# last quarter of the wind-up so the shot reads as "now" rather than "soon".
			# Timing information - kept even when the decorative pass is off.
			var near = p > 0.75
			canvas.draw_line(Vector2.ZERO,direction*length,edge,width*1.5 if active else (2.6 if near else 0.8),true)
			if near and not active: canvas.draw_line(Vector2.ZERO,direction*length,Color(ink.edge_hot.r,ink.edge_hot.g,ink.edge_hot.b,0.55),1.2,true)
			if active:
				canvas.draw_line(Vector2.ZERO,direction*length,Color(1,1,1,0.9),width*0.45,true)
				# Terminate at the resolved endpoint; never imply damage beyond a wall.
				canvas.draw_line(direction*length-normal*0.72,direction*length+normal*0.72,Color(1,1,1,0.85),1.4,true)
		if decor and sweep != 0 and not active:
			canvas.draw_colored_polygon(shape.sector,Color(ink.fill.r,ink.fill.g,ink.fill.b,0.06))
			canvas.draw_line(Vector2.ZERO,direction.rotated(sweep)*length,edge*Color(1,1,1,0.6),1,true)
			var turn = direction.rotated(sweep*p)*length*0.65
			var tangent = turn.normalized().orthogonal()*signf(sweep)
			canvas.draw_polyline(PackedVector2Array([turn-tangent*7-turn.normalized()*4,turn,turn-tangent*7+turn.normalized()*4]),edge,1.8,true)
	elif kind == "cone":
		canvas.draw_colored_polygon(shape.cone,fill)
		canvas.draw_polyline(shape.cone_edge,Color(0.07,0.04,0.08,0.8),4,true)
		canvas.draw_polyline(shape.cone_edge,edge,1.6,true)
		# The advancing inner arc is the time-left reading and is kept either way.
		canvas.draw_arc(Vector2.ZERO,radius*p,direction.angle()-angle,direction.angle()+angle,segments(radius*p,angle*2),edge*Color(1,1,1,0.55),2,true)
		if decor:
			canvas.draw_line(direction*radius*0.3,direction*radius*0.55,edge,1.2,true)
	else:
		canvas.draw_circle(Vector2.ZERO,radius,fill)
		canvas.draw_polyline(shape.ring,Color(0.07,0.04,0.08,0.8),4,true)
		canvas.draw_polyline(shape.ring,edge,1.6+0.5*pulse,true)
		# Both countdown arcs are timing and stay.
		canvas.draw_arc(Vector2.ZERO,radius*(1.0-p),0,TAU,segments(radius*(1.0-p)),edge*Color(1,1,1,0.7),1.5,true)
		canvas.draw_arc(Vector2.ZERO,radius+3,-PI/2,-PI/2+TAU*p,segments(radius+3,TAU*p),edge,2,true)
		if decor and kind == "summon":
			# Three emerging buds distinguish summoning from an impact footprint.
			for i in 3:
				var center = Vector2.RIGHT.rotated(-PI/2+i*TAU/3)*radius*0.48
				canvas.draw_arc(center,4+3*p,0,TAU,12,edge,2,true)
		elif decor and style == "poison":
			# Area denial: an unstable edge plus spore bubbles, not a bare timing circle.
			var wobble = PackedVector2Array()
			for i in 40:
				var a = TAU*i/40.0
				wobble.append(Vector2.RIGHT.rotated(a)*radius*(1.0+0.06*sin(a*5.0+progress*8.0)))
			canvas.draw_polyline(wobble,edge,1.6,true)
			for i in 7:
				var a = i*TAU/7.0+progress*3.0
				canvas.draw_circle(Vector2.RIGHT.rotated(a)*radius*0.55,2.0+2.0*p,Color(ink.edge_hot.r,ink.edge_hot.g,ink.edge_hot.b,0.45))
		elif decor and style == "detonate":
			# Fuse closes monotonically. Four teeth read urgency without strobing
			# or implying the damage radius is changing.
			for i in 4:
				var axis := Vector2.RIGHT.rotated(PI/4+i*PI/2)
				var at: Vector2 = axis*(4+(1-p)*7)
				canvas.draw_line(at,at+axis*3,edge,2,true)
		elif decor:
			canvas.draw_multiline(_marks,edge,1.4,true)
	# Common origin charge halo, never an opaque screen flash.
	if detail_ink or kind == "summon": canvas.draw_arc(Vector2.ZERO,5+4*p,0,TAU,segments(5+4*p),edge,1.4,true)
	if B11Probe.enabled: B11Probe.telegraph_draw_usec += Time.get_ticks_usec()-t0
