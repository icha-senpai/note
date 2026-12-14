package model

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/icha-senpai/note/inkwell/conf"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/dejavu"
	"github.com/icha-senpai/note/third_party/forks/dejavu/entity"
)

func TestPhaseCRepoDateBoundaries(t *testing.T) {
	testCases := []struct {
		zone, day string
		instants  []struct {
			value string
			want  bool
		}
	}{
		{"America/New_York", "2026-03-08", []struct {
			value string
			want  bool
		}{
			{"2026-03-08T04:59:59.999Z", false},
			{"2026-03-08T05:00:00Z", true},
			{"2026-03-09T03:59:59.999Z", true},
			{"2026-03-09T04:00:00Z", false},
		}},
		{"America/New_York", "2026-11-01", []struct {
			value string
			want  bool
		}{
			{"2026-11-01T03:59:59.999Z", false},
			{"2026-11-01T04:00:00Z", true},
			{"2026-11-01T05:30:00Z", true},
			{"2026-11-01T06:30:00Z", true},
			{"2026-11-02T04:59:59.999Z", true},
			{"2026-11-02T05:00:00Z", false},
		}},
		{"America/Sao_Paulo", "2018-11-04", []struct {
			value string
			want  bool
		}{
			{"2018-11-04T02:59:59Z", false},
			{"2018-11-04T03:00:00Z", true},
			{"2018-11-05T01:59:59Z", true},
			{"2018-11-05T02:00:00Z", false},
		}},
	}
	for _, tc := range testCases {
		t.Run(tc.zone+"/"+tc.day, func(t *testing.T) {
			loc, err := time.LoadLocation(tc.zone)
			if err != nil {
				t.Fatal(err)
			}
			filter, err := repoDateFilter(tc.day, tc.day, loc)
			if err != nil {
				t.Fatal(err)
			}
			for _, edge := range tc.instants {
				at, err := time.Parse(time.RFC3339Nano, edge.value)
				if err != nil {
					t.Fatal(err)
				}
				if got := filter(&entity.Index{Created: at.UnixMilli()}); got != edge.want {
					t.Errorf("%s: got %v want %v", edge.value, got, edge.want)
				}
			}
		})
	}
}

func TestPhaseCRepoDateValidation(t *testing.T) {
	oldConf := Conf
	Conf = NewAppConf()
	Conf.Lang = "phase-c-test"
	util.Langs[Conf.Lang] = map[int]string{349: "Choose valid dates with the start date on or before the end date."}
	defer func() {
		delete(util.Langs, Conf.Lang)
		Conf = oldConf
	}()
	for _, tc := range []struct {
		start, end string
		valid      bool
	}{
		{"", "", true}, {"2024-02-29", "2024-02-29", true},
		{"2026-03-08", "", true}, {"", "2026-03-08", true},
		{"2026-02-29", "", false}, {"2026-3-08", "", false},
		{"not a date", "", false}, {"2026-03-09", "2026-03-08", false},
		{"2026-03-08 ", "", false}, {"", "2024-13-01", false},
	} {
		filter, err := repoDateFilter(tc.start, tc.end, time.UTC)
		if (err == nil) != tc.valid {
			t.Errorf("%q..%q: %v", tc.start, tc.end, err)
		}
		if !tc.valid && err != nil && err.Error() != "Choose valid dates with the start date on or before the end date." {
			t.Errorf("%q..%q: unexpected date error %q", tc.start, tc.end, err.Error())
		}
		if tc.start == "" && tc.end == "" && (filter != nil || err != nil) {
			t.Fatal("unbounded filter is not the nil fast path")
		}
	}
	index := func(date string) *entity.Index {
		value, err := time.Parse("2006-01-02", date)
		if err != nil {
			t.Fatal(err)
		}
		return &entity.Index{Created: value.UnixMilli()}
	}
	from, _ := repoDateFilter("2024-02-29", "", time.UTC)
	through, _ := repoDateFilter("", "2024-02-29", time.UTC)
	if from(index("2024-02-28")) || !from(index("2024-02-29")) || !from(index("2024-03-01")) ||
		!through(index("2024-02-28")) || !through(index("2024-02-29")) || through(index("2024-03-01")) {
		t.Fatal("one-sided date bounds are not inclusive")
	}
}

func TestPhaseCRepoTypeStatistics(t *testing.T) {
	files := []*entity.File{}
	for i := 0; i < 12; i++ {
		files = append(files, &entity.File{Path: fmt.Sprintf("file.ext%02d", i)})
	}
	stats := statTypesByPath(files)
	if len(stats) != 11 || stats[10].Type != "Other" || stats[10].Count != 2 {
		t.Fatalf("twelve types = %+v", stats)
	}
	for i := 0; i < 10; i++ {
		if stats[i].Type != fmt.Sprintf(".ext%02d", i) || stats[i].Count != 1 {
			t.Fatalf("unexpected deterministic bucket %d: %+v", i, stats[i])
		}
	}
	files = append(files, &entity.File{Path: "another.ext11"}, &entity.File{Path: "third.ext11"}, &entity.File{Path: "another.ext05"})
	stats = statTypesByPath(files)
	if stats[0].Type != ".ext11" || stats[0].Count != 3 || stats[1].Type != ".ext05" || stats[1].Count != 2 || stats[10].Count != 2 {
		t.Fatalf("mixed type counts = %+v", stats)
	}
	total := 0
	for _, stat := range stats {
		total += stat.Count
	}
	if total != len(files) {
		t.Fatalf("counts sum to %d, files %d", total, len(files))
	}
}

func TestPhaseCSearchTitleReadError(t *testing.T) {
	if os.Getenv("SCRIBLI_PHASE_C_MODEL_CHILD") != "1" {
		command := exec.Command(os.Args[0], "-test.run=^TestPhaseCSearchTitleReadError$", "-test.v")
		command.Env = append(os.Environ(), "SCRIBLI_PHASE_C_MODEL_CHILD=1")
		output, err := command.CombinedOutput()
		if err != nil {
			t.Fatalf("isolated model fixture: %v\n%s", err, output)
		}
		t.Log(string(output))
		return
	}
	root := t.TempDir()
	util.DataDir = filepath.Join(root, "data")
	util.RepoDir = filepath.Join(root, "repo")
	util.TempDir = filepath.Join(root, "temp")
	util.HistoryDir = filepath.Join(root, "history")
	Conf = NewAppConf()
	Conf.Repo = conf.NewRepo()
	Conf.Repo.Key = bytes.Repeat([]byte{4}, 32)
	Conf.Editor = conf.NewEditor()
	Conf.System = &conf.System{ID: "local", Name: "test", OS: "windows"}
	store, err := dejavu.NewStore(util.RepoDir, Conf.Repo.Key)
	if err != nil {
		t.Fatal(err)
	}
	id := "20260308000000-abcdefg"
	file := entity.NewFile("/"+id+".sy", 1, time.Now().UnixMilli())
	file.Chunks = []string{strings.Repeat("c", 40)}
	if err = store.PutFile(file); err != nil {
		t.Fatal(err)
	}
	index := &entity.Index{ID: strings.Repeat("a", 40), Created: time.Now().UnixMilli(), Files: []string{file.ID}, Count: 1}
	if err = store.PutIndex(index); err != nil {
		t.Fatal(err)
	}
	if _, _, _, err = SearchRepoFileByDate(id, 1, "", ""); !errors.Is(err, errSnapshotRead) {
		t.Fatalf("missing title chunk did not return a read error: %v", err)
	}
}
