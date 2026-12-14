// Scribli - Refactor your thinking
// SPDX-License-Identifier: AGPL-3.0-or-later

package sql

import (
	"testing"
	"time"

	"github.com/icha-senpai/note/inkwell/av"
)

func TestGeneratedRecordTime(t *testing.T) {
	block := &av.ValueBlock{ID: "source", Created: 1001, Updated: 2002}
	primary := &av.Value{Type: av.KeyTypeBlock, BlockID: "row", Block: block}
	db := &av.AttributeView{KeyValues: []*av.KeyValues{{Key: &av.Key{Type: av.KeyTypeBlock}, Values: []*av.Value{primary}}}}
	row := &av.TableRow{ID: primary.BlockID, Cells: []*av.TableCell{{BaseValue: &av.BaseValue{ValueType: av.KeyTypeBlock, Value: primary}}}}
	attrs := map[string]map[string]string{"source": {"id": "short", "updated": "invalid"}}
	check := func(created, updated int64) {
		t.Helper()
		if got := generatedRecordTime(db, row, attrs, av.KeyTypeCreated); got != created {
			t.Fatalf("created %d, want %d", got, created)
		}
		if got := generatedRecordTime(db, row, attrs, av.KeyTypeUpdated); got != updated {
			t.Fatalf("updated %d, want %d", got, updated)
		}
	}
	db.MakeProjection()
	check(1001, 2002)
	block.Created, block.Updated = 0, 0
	check(0, 0)
	attrs["source"] = map[string]string{"id": "20240301120000-abcdefg", "updated": "20240401120000"}
	check(time.Date(2024, 3, 1, 12, 0, 0, 0, time.Local).UnixMilli(), time.Date(2024, 4, 1, 12, 0, 0, 0, time.Local).UnixMilli())
	db.MakeHistoricalProjection()
	// Repairs to a legacy projection must not invent previously missing dates.
	block.Created, block.Updated = 3003, 4004
	check(0, 0)
}
