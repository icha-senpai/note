// Scribli contributors. SPDX-License-Identifier: AGPL-3.0-or-later

package av

import "slices"

// Projections share table storage, including column order, filters and grouping.
// Only the client-facing layout changes. Do not pass presentation names to SQL.
var projections = []LayoutType{"list", "timeline", "gantt", "chart", "pivot", "map", "graph", "hierarchy", "form", "dashboard", "feed"}

func Layouts() []LayoutType {
	return append([]LayoutType{LayoutTypeTable, LayoutTypeGallery, LayoutTypeKanban, LayoutTypeCalendar}, projections...)
}

func IsProjection(layout LayoutType) bool { return slices.Contains(projections, layout) }

type Projection struct {
	Kind      LayoutType         `json:"kind"`
	Date      string             `json:"date,omitempty"`
	Relation  string             `json:"relation,omitempty"`
	Latitude  string             `json:"latitude,omitempty"`
	Longitude string             `json:"longitude,omitempty"`
	Category  string             `json:"category,omitempty"`
	Series    string             `json:"series,omitempty"`
	Measure   string             `json:"measure,omitempty"`
	Chart     string             `json:"chart,omitempty"`
	Widget    string             `json:"widget,omitempty"`
	Widgets   []ProjectionWidget `json:"widgets,omitempty"`
}

type ProjectionWidget struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Style    string `json:"style"`
	Height   int    `json:"height,omitempty"`
	Wide     bool   `json:"wide,omitempty"`
	Category string `json:"category,omitempty"`
	Measure  string `json:"measure,omitempty"`
	Series   string `json:"series,omitempty"`
	Date     string `json:"date,omitempty"`
}

func (p *Projection) Remap(ref func(string) string) bool {
	p.Widgets = slices.Clone(p.Widgets)
	fields := []*string{&p.Date, &p.Relation, &p.Latitude, &p.Longitude, &p.Category, &p.Measure, &p.Series}
	for i := range p.Widgets {
		w := &p.Widgets[i]
		fields = append(fields, &w.Category, &w.Measure, &w.Series, &w.Date)
	}
	for _, field := range fields {
		if *field != "" {
			if mapped := ref(*field); mapped != "" {
				*field = mapped
			} else {
				return false
			}
		}
	}
	return true
}

func (v *View) Layout() LayoutType {
	if v.LayoutType == LayoutTypeTable && v.Projection != nil && IsProjection(v.Projection.Kind) {
		return v.Projection.Kind
	}
	return v.LayoutType
}

func RenderedLayout(v Viewable) LayoutType {
	if t, ok := v.(*Table); ok && t.BaseInstance != nil && t.Projection != nil && IsProjection(t.Projection.Kind) {
		return t.Projection.Kind
	}
	return v.GetType()
}
