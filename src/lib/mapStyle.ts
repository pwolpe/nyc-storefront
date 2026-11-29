import type maplibregl from 'maplibre-gl';

export const BASEMAP_STYLE = 'https://tiles.openfreemap.org/styles/positron';

/**
 * Single-hue Swiss vermilion/crimson scale for elevated vacancy (>= 10%).
 * Healthy clusters (< 10%) stay clear (0 fill opacity) and use a subtle graphite tint on hover.
 */
export const VACANCY_COLOR_EXPR: maplibregl.ExpressionSpecification = [
	'step',
	['coalesce', ['get', 'vacancy_rate'], ['get', 'rate'], 0],
	'#111111', // < 10% (shown at 0 opacity resting, 0.06 on hover)
	0.10,
	'#eb6b49', // 10–15%
	0.15,
	'#e04826', // 15–20%
	0.20,
	'#c4281c', // 20–28%
	0.28,
	'#8c1420' // 28%+
];

export const VACANCY_OPACITY_EXPR: maplibregl.ExpressionSpecification = [
	'step',
	['coalesce', ['get', 'vacancy_rate'], ['get', 'rate'], 0],
	0.0, // < 10% healthy turnover = clean map
	0.10,
	0.16,
	0.15,
	0.27,
	0.20,
	0.39,
	0.28,
	0.52
];

export type MapColorMode = 'vacancy' | 'trend' | 'pulse';

export const PULSE_COLOR_EXPR: maplibregl.ExpressionSpecification = [
	'step',
	['coalesce', ['get', 'pulse_count'], 0],
	'#111111', // 0 activity (clear map)
	1,
	'#6ee7b7', // 1–2 active buildings
	3,
	'#10b981', // 3–6 active buildings
	7,
	'#0e7c4f', // 7–14 active buildings
	15,
	'#065f46' // 15+ active buildings
];

export const PULSE_OPACITY_EXPR: maplibregl.ExpressionSpecification = [
	'step',
	['coalesce', ['get', 'pulse_count'], 0],
	0.0,
	1,
	0.16,
	3,
	0.26,
	7,
	0.36,
	15,
	0.48
];

export const TREND_COLOR_EXPR: maplibregl.ExpressionSpecification = [
	'step',
	['coalesce', ['get', 'yoy_change'], 0],
	'#0e6e48', // <= -4 pts (strongly improving)
	-0.04,
	'#1f8a5b', // -4 to -1.5 pts (improving)
	-0.015,
	'#111111', // -1.5 to +1.5 pts (flat / clean map)
	0.015,
	'#e04826', // +1.5 to +4 pts (worsening)
	0.04,
	'#9b1c24' // >= +4 pts (sharply worsening)
];

export const TREND_OPACITY_EXPR: maplibregl.ExpressionSpecification = [
	'step',
	['coalesce', ['get', 'yoy_change'], 0],
	0.44, // <= -4 pts
	-0.04,
	0.25, // -4 to -1.5 pts
	-0.015,
	0.0, // flat = clean map
	0.015,
	0.26, // +1.5 to +4 pts
	0.04,
	0.46 // >= +4 pts
];

export function hoverBorderColorExpr(
	mode: MapColorMode = 'trend'
): maplibregl.ExpressionSpecification {
	if (mode === 'pulse') {
		return [
			'step',
			['coalesce', ['get', 'pulse_count'], 0],
			'#111111',
			1,
			'#0e7c4f',
			7,
			'#065f46'
		];
	}
	if (mode === 'trend') {
		return [
			'case',
			['<=', ['coalesce', ['get', 'yoy_change'], 0], -0.04],
			'#0b5d3c', // strongly improving
			['<=', ['coalesce', ['get', 'yoy_change'], 0], -0.015],
			'#16794b', // improving
			['>=', ['coalesce', ['get', 'yoy_change'], 0], 0.04],
			'#8c1420', // sharply worsening
			['>=', ['coalesce', ['get', 'yoy_change'], 0], 0.015],
			'#c4281c', // worsening
			['>=', ['coalesce', ['get', 'vacancy_rate'], 0], 0.16],
			'#7a1f45', // flat YoY but chronically stuck >= 16%
			'#111111' // steady / healthy
		];
	}
	return [
		'step',
		['coalesce', ['get', 'vacancy_rate'], 0],
		'#111111', // < 10%
		0.10,
		'#d95333', // 10–15%
		0.15,
		'#c9361b', // 15–20%
		0.20,
		'#a81e18', // 20–28%
		0.28,
		'#700d18' // 28%+
	];
}

export function spotlightOpacityExpr(
	activeId: string,
	mode: MapColorMode = 'vacancy',
	hasHeatOverlay = false
): maplibregl.ExpressionSpecification {
	if (mode === 'pulse') {
		return [
			'case',
			['==', ['get', 'id'], activeId],
			hasHeatOverlay ? 0.06 : 0.24,
			[
				'step',
				['coalesce', ['get', 'pulse_count'], 0],
				0.0,
				1,
				0.08,
				3,
				0.13,
				7,
				0.18,
				15,
				0.24
			]
		];
	}
	if (mode === 'trend') {
		return [
			'case',
			['==', ['get', 'id'], activeId],
			hasHeatOverlay
				? [
						'step',
						['coalesce', ['get', 'yoy_change'], 0],
						0.12,
						-0.04,
						0.07,
						-0.015,
						0.03,
						0.015,
						0.07,
						0.04,
						0.11
					]
				: [
						'step',
						['coalesce', ['get', 'yoy_change'], 0],
						0.54,
						-0.04,
						0.34,
						-0.015,
						0.07,
						0.015,
						0.35,
						0.04,
						0.56
					],
			[
				'step',
				['coalesce', ['get', 'yoy_change'], 0],
				0.18,
				-0.04,
				0.10,
				-0.015,
				0.0,
				0.015,
				0.10,
				0.04,
				0.18
			]
		];
	}
	return [
		'case',
		['==', ['get', 'id'], activeId],
		hasHeatOverlay
			? 0.04
			: [
					'step',
					['coalesce', ['get', 'vacancy_rate'], 0],
					0.06, // subtle neutral tint when hovering a healthy (<10%) cluster
					0.10,
					0.22,
					0.15,
					0.34,
					0.20,
					0.46,
					0.28,
					0.58
				],
		// Softly dim all other clusters while hovering one
		[
			'step',
			['coalesce', ['get', 'vacancy_rate'], 0],
			0.0,
			0.10,
			0.06,
			0.15,
			0.10,
			0.20,
			0.15,
			0.28,
			0.20
		]
	];
}

/**
 * Quiet crisp hairlines for 0%-vacant commercial blocks inside the hovered cluster,
 * sized tightly to fit inside the basemap street grid.
 */
export const HOVER_CLEAR_SEGMENTS_PAINT: maplibregl.LineLayerSpecification['paint'] = {
	'line-color': '#c2c2ba',
	'line-width': [
		'interpolate',
		['linear'],
		['zoom'],
		11,
		0.75,
		13,
		1.3,
		15,
		2.6,
		17,
		5.0
	],
	'line-opacity': 0.72
};

/**
 * Street-fitted vacancy corridors inside the hovered cluster.
 * Uses a clean uniform street width matching the basemap roads so color carries intensity.
 */
export const HOVER_HOT_SEGMENTS_PAINT: maplibregl.LineLayerSpecification['paint'] = {
	'line-color': [
		'step',
		['coalesce', ['get', 'rate'], 0],
		'#e7a189', // > 0 to 10%
		0.10,
		'#e3653e', // 10–16%
		0.16,
		'#d42e1b', // 16–25%
		0.25,
		'#7d0e1c' // 25%+
	],
	'line-width': [
		'interpolate',
		['linear'],
		['zoom'],
		11,
		1.0,
		13,
		1.7,
		15,
		3.4,
		17,
		6.2
	],
	'line-opacity': 0.96
};

/**
 * Upgrades OpenFreeMap Positron for clean NYC street navigation:
 *  - Lowers minzoom on `highway-name-minor` (15 -> 12.6) so cross-streets appear early.
 *  - Uses crisp dark-slate labels with subtle white halos so the underlying grid stays legible.
 */
export function prepareStreetGridBasemap(map: maplibregl.Map): {
	underRoadsId?: string;
	underLabelsId?: string;
} {
	const styleLayers = map.getStyle().layers || [];
	const underRoadsId =
		styleLayers.find((l) => l.id === 'highway_minor' || l.id === 'highway_path')?.id ||
		styleLayers.find((l) => /highway|road/i.test(l.id) && l.type === 'line')?.id ||
		styleLayers.find((l) => l.type === 'symbol')?.id;
	const underLabelsId =
		styleLayers.find((l) => l.id === 'highway-name-path' || l.id === 'highway-name-minor')?.id ||
		styleLayers.find((l) => l.type === 'symbol')?.id;

	if (map.getLayer('highway_minor')) {
		map.setPaintProperty('highway_minor', 'line-color', 'rgba(255, 255, 255, 0.94)');
		map.setPaintProperty('highway_minor', 'line-width', [
			'interpolate',
			['linear'],
			['zoom'],
			11,
			0.75,
			13,
			1.6,
			15,
			4.2,
			17,
			8.5
		]);
	}

	if (map.getLayer('highway_major_casing')) {
		map.setPaintProperty('highway_major_casing', 'line-color', 'rgba(17, 17, 17, 0.16)');
	}

	if (map.getLayer('highway_major_inner')) {
		map.setPaintProperty('highway_major_inner', 'line-color', '#ffffff');
	}

	if (map.getLayer('highway-name-minor')) {
		map.setLayerZoomRange('highway-name-minor', 13.3, 24);
		map.setLayoutProperty('highway-name-minor', 'text-font', ['Noto Sans Regular']);
		map.setLayoutProperty('highway-name-minor', 'symbol-spacing', 280);
		map.setLayoutProperty('highway-name-minor', 'text-padding', 5);
		map.setLayoutProperty('highway-name-minor', 'text-letter-spacing', 0.02);
		map.setLayoutProperty('highway-name-minor', 'text-size', [
			'interpolate',
			['linear'],
			['zoom'],
			13.3,
			9.5,
			14.8,
			10.5,
			16.5,
			11.8
		]);
		map.setPaintProperty('highway-name-minor', 'text-color', [
			'interpolate',
			['linear'],
			['zoom'],
			13.3,
			'#7a7a74',
			15.5,
			'#565650'
		]);
		map.setPaintProperty('highway-name-minor', 'text-halo-color', 'rgba(255, 255, 255, 0.84)');
		map.setPaintProperty('highway-name-minor', 'text-halo-width', 1.3);
		map.setPaintProperty('highway-name-minor', 'text-halo-blur', 0.5);
	}

	if (map.getLayer('highway-name-major')) {
		map.setLayerZoomRange('highway-name-major', 11.4, 24);
		map.setLayoutProperty('highway-name-major', 'text-font', ['Noto Sans Regular']);
		map.setLayoutProperty('highway-name-major', 'symbol-spacing', 320);
		map.setLayoutProperty('highway-name-major', 'text-padding', 6);
		map.setLayoutProperty('highway-name-major', 'text-letter-spacing', 0.03);
		map.setLayoutProperty('highway-name-major', 'text-size', [
			'interpolate',
			['linear'],
			['zoom'],
			11.5,
			9.5,
			13.5,
			10.8,
			16,
			12.5
		]);
		map.setPaintProperty('highway-name-major', 'text-color', [
			'interpolate',
			['linear'],
			['zoom'],
			11.5,
			'#686862',
			14.5,
			'#44443f'
		]);
		map.setPaintProperty('highway-name-major', 'text-halo-color', 'rgba(255, 255, 255, 0.86)');
		map.setPaintProperty('highway-name-major', 'text-halo-width', 1.5);
		map.setPaintProperty('highway-name-major', 'text-halo-blur', 0.5);
	}

	for (const id of ['label_other', 'label_village', 'label_town']) {
		if (map.getLayer(id)) {
			map.setPaintProperty(id, 'text-color', '#4f4f4a');
			map.setPaintProperty(id, 'text-halo-color', 'rgba(255, 255, 255, 0.88)');
			map.setPaintProperty(id, 'text-halo-width', 1.6);
		}
	}

	return { underRoadsId, underLabelsId };
}
