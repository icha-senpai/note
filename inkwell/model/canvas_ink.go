// Scribli contributors. SPDX-License-Identifier: AGPL-3.0-or-later
package model

import (
	"encoding/xml"
	"errors"
	"math"
	"os"
	"regexp"
	"strconv"
	"strings"

	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type CanvasInk struct {
	Width   float64     `json:"width"`
	Height  float64     `json:"height"`
	Strokes []InkStroke `json:"strokes"`
}

type InkStroke struct {
	ID       string    `json:"id"`
	Color    string    `json:"color" xml:"stroke,attr"`
	Width    float64   `json:"width" xml:"stroke-width,attr"`
	Opacity  float64   `json:"opacity" xml:"stroke-opacity,attr"`
	Points   []float64 `json:"points" xml:"-"`
	Pressure []float64 `json:"pressure,omitempty" xml:"-"`
	Source   string    `json:"-" xml:"points,attr"`
}

var inkColor = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

func (ink *CanvasInk) validate() error {
	if ink == nil || ink.Width <= 0 || ink.Height <= 0 || ink.Width > 1e7 || ink.Height > 1e7 || ink.Strokes == nil || len(ink.Strokes) > 4096 {
		return errors.New("invalid Canvas ink dimensions or stroke count")
	}
	seen := map[string]bool{}
	total := 0
	for _, s := range ink.Strokes {
		total += len(s.Points)
		if s.ID == "" || seen[s.ID] || !inkColor.MatchString(s.Color) || s.Width <= 0 || s.Width > 1e6 || s.Opacity < 0 || s.Opacity > 1 || len(s.Points) < 4 || len(s.Points)%2 != 0 || total > 500000 {
			return errors.New("invalid or oversized Canvas ink stroke")
		}
		seen[s.ID] = true
		if s.Pressure != nil && len(s.Pressure) != len(s.Points)/2 {
			return errors.New("expected one Canvas pressure sample per point")
		}
		for _, p := range s.Pressure {
			if p < 0 || p > 1 || math.IsNaN(p) {
				return errors.New("invalid Canvas pen pressure")
			}
		}
		for _, p := range s.Points {
			if math.Abs(p) > 1e8 || math.IsNaN(p) {
				return errors.New("invalid Canvas ink coordinate")
			}
		}
	}
	return nil
}

// Read only polylines emitted by the bundled converter. Keep the original
// SVG as the file node fallback, including when editing limits are exceeded.
func readOneNoteInk(file string) (*CanvasInk, error) {
	var svg struct {
		View    string      `xml:"viewBox,attr"`
		Strokes []InkStroke `xml:"polyline"`
	}
	f, err := os.Open(file)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	if err = xml.NewDecoder(f).Decode(&svg); err != nil {
		return nil, err
	}
	fields := strings.Fields(svg.View)
	if len(fields) != 4 {
		return nil, errors.New("invalid OneNote ink bounds")
	}
	var box [4]float64
	for i, v := range fields {
		if box[i], err = strconv.ParseFloat(v, 64); err != nil {
			return nil, err
		}
	}
	ink := &CanvasInk{Width: box[2], Height: box[3], Strokes: []InkStroke{}}
	count := 0
	for _, s := range svg.Strokes {
		if s.Source == "" {
			continue
		}
		s.ID = ast.NewNodeID()
		for _, pair := range strings.Fields(s.Source) {
			count++
			if count > 250000 || len(ink.Strokes) >= 4096 {
				return nil, nil
			}
			a, b, _ := strings.Cut(pair, ",")
			x, ex := strconv.ParseFloat(a, 64)
			y, ey := strconv.ParseFloat(b, 64)
			if ex != nil || ey != nil {
				return nil, errors.New("invalid OneNote stroke")
			}
			s.Points = append(s.Points, math.Round((x-box[0])*1000)/1000, math.Round((y-box[1])*1000)/1000)
		}
		s.Source = ""
		ink.Strokes = append(ink.Strokes, s)
	}
	if ink.validate() != nil {
		return nil, nil
	}
	return ink, nil
}
