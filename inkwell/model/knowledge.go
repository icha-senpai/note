package model

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/icha-senpai/note/inkwell/av"
	"github.com/icha-senpai/note/inkwell/conf"
	"github.com/icha-senpai/note/inkwell/sql"
	"github.com/icha-senpai/note/inkwell/treenode"
	"github.com/icha-senpai/note/inkwell/util"
	"github.com/icha-senpai/note/third_party/forks/gulu"
	"github.com/icha-senpai/note/third_party/forks/lute/ast"
)

type KnowledgeField struct {
	Formula string `json:"formula,omitempty"`
	ID      string `json:"id"`
	Name    string `json:"name"`
	Type    string `json:"type"`
	Inherit bool   `json:"inherit"`
}

type KnowledgeRequest struct {
	VerifyCopies     bool                 `json:"verifyCopies,omitempty"`
	DatabaseName     string               `json:"databaseName,omitempty"`
	DatabaseBlock    string               `json:"databaseBlock,omitempty"`
	HistoryCapture   string               `json:"historyCapture,omitempty"`
	Template         *NotebookTemplate    `json:"template,omitempty"`
	TemplateID       string               `json:"templateID,omitempty"`
	TemplateTitle    string               `json:"templateTitle,omitempty"`
	TemplateParent   string               `json:"templateParent,omitempty"`
	EditorLayout     *EditorLayout        `json:"editorLayout,omitempty"`
	EmbedVersion     string               `json:"embedVersion,omitempty"`
	EmbedAfter       string               `json:"embedAfter,omitempty"`
	EmbedPastPins    bool                 `json:"embedPastPins,omitempty"`
	EmbedReplacement string               `json:"embedReplacement,omitempty"`
	EmbedVersions    bool                 `json:"embedVersions,omitempty"`
	EmbedMode        string               `json:"embedMode,omitempty"`
	HealthScan       string               `json:"healthScan,omitempty"`
	Operation        string               `json:"operation,omitempty"`
	PageSize         int                  `json:"pageSize,omitempty"`
	IncludeImages    bool                 `json:"includeImages,omitempty"`
	CheckpointName   string               `json:"checkpointName,omitempty"`
	CheckpointID     string               `json:"checkpointID,omitempty"`
	Spatial          *SpatialRequest      `json:"spatial,omitempty"`
	Kit              *KitRequest          `json:"kit,omitempty"`
	DatabaseAction   *DatabaseAction      `json:"databaseAction,omitempty"`
	RecordLayout     *RecordLayout        `json:"recordLayout,omitempty"`
	DatabaseRevision string               `json:"databaseRevision,omitempty"`
	ItemID           string               `json:"itemID,omitempty"`
	TimeChange       *TimeChange          `json:"timeChange,omitempty"`
	Project          *ProjectRequest      `json:"project,omitempty"`
	Dashboard        DashboardControls    `json:"dashboard,omitempty"`
	Report           *ReportRequest       `json:"report,omitempty"`
	TaskState        string               `json:"taskState,omitempty"`
	IncludeSources   bool                 `json:"includeSources,omitempty"`
	IncludeLinks     bool                 `json:"includeLinks,omitempty"`
	IncludeIncoming  bool                 `json:"includeIncoming,omitempty"`
	IncludeItems     bool                 `json:"includeItems,omitempty"`
	Batch            *DatabaseBatch       `json:"batch,omitempty"`
	Editorial        *EditorialRequest    `json:"editorial,omitempty"`
	Manuscript       *Manuscript          `json:"manuscript,omitempty"`
	ManuscriptID     string               `json:"manuscriptID,omitempty"`
	RestoreRevision  string               `json:"restoreRevision,omitempty"`
	RestoreSection   string               `json:"restoreSection,omitempty"`
	Capture          *NotebookCapture     `json:"capture,omitempty"`
	CaptureParent    string               `json:"captureParent,omitempty"`
	Workspace        *NotebookWorkspace   `json:"workspace,omitempty"`
	Access           *KnowledgeAccess     `json:"access,omitempty"`
	Rule             *KnowledgeRule       `json:"rule,omitempty"`
	RuleID           string               `json:"ruleID,omitempty"`
	RunID            string               `json:"runID,omitempty"`
	Plan             string               `json:"plan,omitempty"`
	Query            *KnowledgeQuery      `json:"query,omitempty"`
	Collection       *KnowledgeCollection `json:"collection,omitempty"`
	CollectionID     string               `json:"collectionID,omitempty"`
	Drill            *KnowledgeFilter     `json:"drill,omitempty"`
	Schema           *KnowledgeSchema     `json:"schema,omitempty"`
	TypeID           string               `json:"typeID,omitempty"`
	Action           string               `json:"action"`
	Notebook         string               `json:"notebook"`
	Object           string               `json:"object"`
	Revision         string               `json:"revision"`
	At               string               `json:"at,omitempty"`
	Explain          bool                 `json:"explain,omitempty"`
	Field            KnowledgeField       `json:"field"`
	Value            any                  `json:"value,omitempty"`
	Target           string               `json:"target,omitempty"`
	Kind             string               `json:"kind,omitempty"`
	Document         string               `json:"document,omitempty"`
	Search           string               `json:"search,omitempty"`
	Page             int                  `json:"page,omitempty"`
}

type KnowledgeEvent struct {
	ImportReceipt  *ImportReceipt       `json:"importReceipt,omitempty"`
	Template       *NotebookTemplate    `json:"template,omitempty"`
	EditorLayout   *EditorLayout        `json:"editorLayout,omitempty"`
	DatabaseAction *DatabaseAction      `json:"databaseAction,omitempty"`
	RecordLayout   *RecordLayout        `json:"recordLayout,omitempty"`
	Project        *ProjectRequest      `json:"project,omitempty"`
	TimeEntry      *TimeEntry           `json:"timeEntry,omitempty"`
	CollectionID   string               `json:"collectionID,omitempty"`
	Manuscript     *Manuscript          `json:"manuscript,omitempty"`
	Capture        *NotebookCapture     `json:"capture,omitempty"`
	Workspace      *NotebookWorkspace   `json:"workspace,omitempty"`
	RelationshipID string               `json:"relationshipID,omitempty"`
	Access         *KnowledgeAccess     `json:"access,omitempty"`
	Rule           *KnowledgeRule       `json:"rule,omitempty"`
	Runs           []KnowledgeRun       `json:"runs,omitempty"`
	Collection     *KnowledgeCollection `json:"collection,omitempty"`
	Schema         *KnowledgeSchema     `json:"schema,omitempty"`
	TypeID         string               `json:"typeID,omitempty"`
	Revision       string               `json:"revision"`
	Time           time.Time            `json:"time"`
	Source         string               `json:"source"`
	Action         string               `json:"action"`
	Object         string               `json:"object"`
	Field          KnowledgeField       `json:"field"`
	Value          any                  `json:"value,omitempty"`
	Target         string               `json:"target,omitempty"`
}

type knowledgeJournal struct {
	Version  int              `json:"version"`
	Notebook string           `json:"notebook"`
	Events   []KnowledgeEvent `json:"events"`
}

type KnowledgeLink struct {
	ID    string `json:"id,omitempty"`
	Field string `json:"field"`
	From  string `json:"from"`
	To    string `json:"to"`
}

type KnowledgeObject struct {
	BoundSource  *KnowledgeObject  `json:"boundSource,omitempty"`
	Capture      *NotebookCapture  `json:"capture,omitempty"`
	Relationship *KnowledgeLink    `json:"relationship,omitempty"`
	NativeID     string            `json:"nativeID,omitempty"`
	Anchors      []KnowledgeAnchor `json:"anchors,omitempty"`
	Parent       string            `json:"parent,omitempty"`
	BoundBlock   string            `json:"boundBlock,omitempty"`
	Unavailable  bool              `json:"unavailable,omitempty"`
	Errors       map[string]string `json:"errors,omitempty"`
	TypeID       string            `json:"typeID,omitempty"`
	Layout       string            `json:"layout,omitempty"`
	Role         string            `json:"role,omitempty"`
	FieldOrder   []string          `json:"fieldOrder,omitempty"`
	ID           string            `json:"id"`
	Kind         string            `json:"kind"`
	Title        string            `json:"title"`
	Document     string            `json:"document,omitempty"`
	Properties   map[string]any    `json:"properties"`
	Origins      map[string]string `json:"origins"`
	Links        []KnowledgeLink   `json:"links"`
}

type KnowledgeResult struct {
	CheckpointAudit  *CheckpointAudit       `json:"checkpointAudit,omitempty"`
	Retention        *CheckpointRetention   `json:"retention,omitempty"`
	CaptureDocument  *CaptureDocument       `json:"captureDocument,omitempty"`
	Templates        []NotebookTemplate     `json:"templates,omitempty"`
	TemplateSource   string                 `json:"templateSource,omitempty"`
	TemplateDocument *TemplateDocument      `json:"templateDocument,omitempty"`
	EditorLayout     *EditorLayoutResult    `json:"editorLayout,omitempty"`
	Embed            *ReusableEmbed         `json:"embed,omitempty"`
	Connector        *OpenAIGrant           `json:"connector,omitempty"`
	ConnectorToken   string                 `json:"connectorToken,omitempty"`
	Impact           *PropertyImpact        `json:"impact,omitempty"`
	Provenance       []PropertyChange       `json:"provenance,omitempty"`
	Calculation      []CalculationStep      `json:"calculation,omitempty"`
	NextPage         int                    `json:"nextPage,omitempty"`
	DashboardCopies  []DashboardCopy        `json:"dashboardCopies,omitempty"`
	DashboardCopy    *DashboardCopy         `json:"dashboardCopy,omitempty"`
	DamagedCopies    int                    `json:"damagedCopies,omitempty"`
	DamagedCopyIDs   []string               `json:"damagedCopyIDs,omitempty"`
	Checkpoint       *DatabaseCheckpoint    `json:"checkpoint,omitempty"`
	Spatial          *DatabaseSpatial       `json:"spatial,omitempty"`
	Kit              *KitResult             `json:"kit,omitempty"`
	Record           *RecordPage            `json:"record,omitempty"`
	TimeLog          *TimeLog               `json:"timeLog,omitempty"`
	Project          *DatabaseProject       `json:"project,omitempty"`
	Widgets          []DashboardResult      `json:"widgets,omitempty"`
	Report           *DatabaseReport        `json:"report,omitempty"`
	Tasks            []WorkspaceTask        `json:"tasks,omitempty"`
	Batch            *DatabaseBatchResult   `json:"batch,omitempty"`
	Database         *DatabaseDescription   `json:"database,omitempty"`
	Manuscripts      []Manuscript           `json:"manuscripts,omitempty"`
	Draft            *ManuscriptDraft       `json:"draft,omitempty"`
	Health           *KnowledgeHealth       `json:"health,omitempty"`
	Workspace        NotebookWorkspace      `json:"workspace"`
	Destinations     []WorkspaceDestination `json:"destinations,omitempty"`
	Access           KnowledgeAccess        `json:"access"`
	Client           string                 `json:"client"`
	Rules            []KnowledgeRule        `json:"rules"`
	Runs             []KnowledgeRun         `json:"runs,omitempty"`
	Plan             string                 `json:"plan,omitempty"`
	Collections      []KnowledgeCollection  `json:"collections"`
	Summary          *KnowledgeSummary      `json:"summary,omitempty"`
	Groups           []KnowledgeSummary     `json:"groups,omitempty"`
	PreviewID        string                 `json:"previewID,omitempty"`
	Schemas          []KnowledgeSchema      `json:"schemas"`
	Notebook         string                 `json:"notebook"`
	Revision         string                 `json:"revision"`
	Fields           []KnowledgeField       `json:"fields"`
	Objects          []KnowledgeObject      `json:"objects"`
	Total            int                    `json:"total"`
	History          []KnowledgeEvent       `json:"history,omitempty"`
}

var knowledgeLock sync.Mutex

func KnowledgeRead(action string) bool {
	if action == "verify_database_checkpoints" || action == "preview_retire_checkpoint" {
		return true
	}
	if action == "preview_capture" {
		return true
	}
	if action == "templates" || action == "preview_template" {
		return true
	}
	if action == "editor_layout" {
		return true
	}
	if action == "embed" || action == "preview_embed" || action == "embed_sources" {
		return true
	}
	if action == "openai_status" {
		return true
	}
	if action == "provenance" || action == "preview_change" {
		return true
	}
	if action == "preview_dashboard" || action == "dashboard_copies" {
		return true
	}
	if action == "database_spatial" {
		return true
	}
	if action == "preview_kit" || action == "export_kit" {
		return true
	}
	if action == "record" || action == "preview_record" {
		return true
	}
	if action == "database_report" || action == "dashboard" || action == "database_project" || action == "time_log" {
		return true
	}
	if action == "tasks" {
		return true
	}
	if action == "preview_cells" {
		return true
	}
	if action == "describe_database" || action == "memberships" {
		return true
	}
	if action == "workspace" || action == "home" || action == "health" || action == "manuscripts" {
		return true
	}
	return action == "get" || action == "query" || action == "history" || action == "preview_type" || action == "preview_formula" || action == "preview_run" || action == "runs"
}

// Keep metadata out of .sy and database membership fields. A notebook's
// journal travels with its snapshots and uses the same lock boundary.
func knowledgePath(box string) (string, error) {
	if !ast.IsNodeIDPattern(box) || util.DataDir == "" {
		return "", ErrInvalidID
	}
	path := filepath.Join(util.DataDir, box)
	for _, p := range []string{path, filepath.Join(path, ".scribli"), filepath.Join(path, ".scribli", "conf.json"), filepath.Join(path, "storage"), filepath.Join(path, "storage", "knowledge.json")} {
		if util.IsSymlinkPath(p) {
			return "", errors.New("invalid knowledge storage path")
		}
	}
	data, err := os.ReadFile(filepath.Join(path, ".scribli", "conf.json"))
	var cfg conf.BoxConf
	if err != nil || json.Unmarshal(data, &cfg) != nil || cfg.Closed {
		return "", errors.New("open the notebook first")
	}
	return filepath.Join(path, "storage", "knowledge.json"), nil
}

func knowledgeCrypt(box string, data []byte, seal bool) ([]byte, error) {
	if !IsEncryptedBox(box) {
		if util.IsCiphertext(data) {
			return nil, errors.New("missing notebook encryption context")
		}
		return data, nil
	}
	dek, err := GetDEKIfUnlocked(box)
	if err != nil || len(dek) != 32 {
		return nil, errors.New("unlock notebook first")
	}
	defer clear(dek)
	key := util.DeriveSubKey(dek, "scribli/knowledge/v1")
	defer clear(key)
	aad := []byte("scribli:knowledge:v1:" + box)
	if seal {
		return util.EncryptWithAAD(key, data, aad)
	}
	return util.DecryptWithAAD(key, data, aad)
}

func readKnowledgeData(path, box string) ([]byte, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return knowledgeCrypt(box, data, false)
}

func readKnowledge(path, box string) (*knowledgeJournal, error) {
	raw, err := readKnowledgeData(path, box)
	if os.IsNotExist(err) {
		return &knowledgeJournal{Version: 1, Notebook: box}, nil
	}
	if err != nil {
		return nil, err
	}
	defer clear(raw)
	var j knowledgeJournal
	if json.Unmarshal(raw, &j) != nil || j.Version != 1 || j.Notebook != box || len(j.Events) == 0 {
		return nil, errors.New("invalid or unsupported knowledge journal")
	}
	return &j, nil
}

func (j *knowledgeJournal) save(path string) error {
	raw, err := json.Marshal(j)
	if err != nil {
		return err
	}
	defer clear(raw)
	data, err := knowledgeCrypt(j.Notebook, raw, true)
	if err != nil {
		return err
	}
	if err = os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	if err = gulu.File.WriteFileSafer(path, data, 0600); err != nil {
		return err
	}
	IncSync()
	return nil
}

type knowledgeState struct {
	templates       map[string]NotebookTemplate
	editorLayouts   map[string]EditorLayout
	databaseActions map[string]map[string]DatabaseAction
	recordLayouts   map[string]*RecordLayout
	projects        map[string]*ProjectRequest
	timeEntries     map[string]TimeEntry
	activeTimer     string
	manuscripts     map[string]Manuscript
	captures        map[string]*NotebookCapture
	workspace       NotebookWorkspace
	knowledgeAutomation
	collections   map[string]KnowledgeCollection
	formulas      map[string]*knowledgeFormula
	schemas       map[string]KnowledgeSchema
	types         map[string]string
	fields        map[string]KnowledgeField
	values        map[string]map[string]any
	edges         map[string]map[KnowledgeLink]string
	relationships map[string]KnowledgeLink
	revision      string
}

func (s *knowledgeState) apply(e KnowledgeEvent) error {
	if e.Revision == "" || !knowledgeID(e.Object) || (slices.Contains([]string{"define", "set", "clear", "link", "unlink"}, e.Action) && !ast.IsNodeIDPattern(e.Field.ID)) {
		return errors.New("invalid knowledge event")
	}
	id := e.Field.ID
	switch e.Action {
	case "save_template":
		if e.Template == nil || !e.Template.valid() {
			return errors.New("invalid notebook template event")
		}
		if s.templates == nil {
			s.templates = map[string]NotebookTemplate{}
		}
		if e.Template.Default {
			for id, t := range s.templates {
				if t.Default {
					t.Default = false
					s.templates[id] = t
				}
			}
		}
		s.templates[e.Template.ID] = *e.Template
	case "save_editor_layout":
		if e.EditorLayout == nil || !e.EditorLayout.valid() || !ast.IsNodeIDPattern(e.Object) {
			return errors.New("invalid editor layout event")
		}
		if s.editorLayouts == nil {
			s.editorLayouts = map[string]EditorLayout{}
		}
		s.editorLayouts[e.Object] = *e.EditorLayout
	case "save_database_action":
		if e.DatabaseAction == nil || !ast.IsNodeIDPattern(e.DatabaseAction.ID) || !strings.HasPrefix(e.Object, "database:") {
			return errors.New("invalid action definition")
		}
		if s.databaseActions == nil {
			s.databaseActions = map[string]map[string]DatabaseAction{}
		}
		if s.databaseActions[e.Object] == nil {
			s.databaseActions[e.Object] = map[string]DatabaseAction{}
		}
		action := *e.DatabaseAction
		if action.Trigger == "schedule" {
			action.source = e.Source
		}
		s.databaseActions[e.Object][e.DatabaseAction.ID] = action
	case "save_record_layout":
		if e.RecordLayout == nil || !strings.HasPrefix(e.Object, "database:") {
			return errors.New("invalid record layout event")
		}
		if s.recordLayouts == nil {
			s.recordLayouts = map[string]*RecordLayout{}
		}
		s.recordLayouts[e.Object] = e.RecordLayout
	case "save_project":
		if !strings.HasPrefix(e.Object, "database:") || e.Project == nil || e.Project.Schedule == "" {
			return errors.New("invalid saved project")
		}
		if s.projects == nil {
			s.projects = map[string]*ProjectRequest{}
		}
		s.projects[e.Object] = e.Project
	case "time_change":
		if err := s.applyTime(e.TimeEntry); err != nil {
			return err
		}
	case "save_manuscript", "editorial":
		if e.Manuscript == nil || !ast.IsNodeIDPattern(e.Manuscript.ID) {
			return errors.New("invalid manuscript event")
		}
		if s.manuscripts == nil {
			s.manuscripts = map[string]Manuscript{}
		}
		s.manuscripts[e.Manuscript.ID] = *e.Manuscript
	case "capture":
		if !strings.HasPrefix(e.Object, "capture:") || e.Capture == nil || !e.Capture.valid() {
			return errors.New("invalid capture event")
		}
		if s.captures == nil {
			s.captures = map[string]*NotebookCapture{}
		}
		s.captures[e.Object] = e.Capture
	case "save_workspace":
		if e.Workspace == nil {
			return errors.New("invalid workspace event")
		}
		if err := e.Workspace.validate(); err != nil {
			return err
		}
		s.workspace = *e.Workspace
	case "access":
		if e.Source != "local-ui" || e.Access == nil || !e.Access.valid() {
			return errors.New("invalid knowledge access policy")
		}
	case "rule":
		if e.Rule == nil {
			return errors.New("missing automation definition")
		}
		if err := s.validateRule(*e.Rule); err != nil {
			return err
		}
		s.rules[e.Rule.ID] = *e.Rule
		delete(s.schedules, e.Rule.ID)
		if e.Rule.Trigger == "schedule" && !e.Rule.Disabled {
			if s.schedules == nil {
				s.schedules = map[string]scheduleState{}
			}
			state := scheduleState{source: e.Source}
			for i := len(s.runs) - 1; i >= 0; i-- {
				if r := s.runs[i]; r.Rule == e.Rule.ID && r.Trigger == "schedule" {
					state.last = r.Slot
					break
				}
			}
			s.schedules[e.Rule.ID] = state
		}
	case "run":
		if len(e.Runs) != 1 {
			return errors.New("missing run record")
		}
	case "rollback_import":
		if !ast.IsNodeIDPattern(e.Object) {
			return errors.New("invalid import document")
		}
	case "collection":
		if e.Collection == nil || !ast.IsNodeIDPattern(e.Collection.ID) {
			return errors.New("invalid stored collection")
		}
		if err := s.validateQuery(e.Collection.Query); err != nil {
			return err
		}
		if err := s.validateLocalFields(*e.Collection); err != nil {
			return err
		}
		s.collections[e.Collection.ID] = *e.Collection
	case "set_local", "clear_local":
		if err := s.applyLocal(e); err != nil {
			return err
		}
	case "schema":
		if e.Schema == nil || !ast.IsNodeIDPattern(e.Schema.ID) {
			return errors.New("missing schema")
		}
		if err := s.checkSchema(*e.Schema); err != nil {
			return err
		}
		s.schemas[e.Schema.ID] = *e.Schema
	case "assign":
		if e.TypeID != "" && s.schemas[e.TypeID].ID == "" {
			return errors.New("unknown object type")
		}
		s.types[e.Object] = e.TypeID
	case "define":
		if old, exists := s.fields[id]; exists && (old.Type != e.Field.Type || (old.Formula == "") != (e.Field.Formula == "")) {
			return errors.New("field kind cannot change")
		}
		if e.Field.Formula != "" {
			if e.Field.Inherit {
				return errors.New("computed fields cannot inherit")
			}
			if err := s.installFormula(e.Field); err != nil {
				return err
			}
		}
		s.fields[id] = e.Field
	case "set":
		if !validKnowledgeValue(s.fields[id].Type, e.Value) || s.fields[id].Formula != "" {
			return errors.New("invalid stored field value")
		}
		if s.values[e.Object] == nil {
			s.values[e.Object] = map[string]any{}
		}
		s.values[e.Object][id] = e.Value
	case "clear":
		delete(s.values[e.Object], id)
	case "link", "unlink":
		edge := KnowledgeLink{Field: id, From: e.Object, To: e.Target}
		if !knowledgeID(e.Target) || strings.HasPrefix(e.Object, "relationship:") || strings.HasPrefix(e.Target, "relationship:") {
			return errors.New("invalid relationship endpoints")
		}
		relationshipID := s.edges[e.Object][edge]
		if e.Action == "link" {
			// The original link revision is stable even for pre-existing journals.
			relationshipID = knowledgeRelationshipID(e.Revision)
			s.relationships[relationshipID] = edge
		} else {
			delete(s.relationships, relationshipID)
		}
		for _, id := range []string{edge.From, edge.To} {
			if e.Action == "link" {
				if s.edges[id] == nil {
					s.edges[id] = map[KnowledgeLink]string{}
				}
				s.edges[id][edge] = relationshipID
			} else {
				delete(s.edges[id], edge)
			}
		}
	default:
		return errors.New("unsupported knowledge event")
	}
	if e.Action == "set" || e.Action == "clear" {
		s.lastWrite[[2]string{e.Object, id}] = e.Revision
	}
	for _, run := range e.Runs {
		if err := s.recordRun(run); err != nil {
			return err
		}
	}
	s.revision = e.Revision
	return nil
}

func (j *knowledgeJournal) replay(at string) (*knowledgeState, error) {
	s := &knowledgeState{formulas: map[string]*knowledgeFormula{}, schemas: map[string]KnowledgeSchema{}, types: map[string]string{}, fields: map[string]KnowledgeField{}, values: map[string]map[string]any{}, edges: map[string]map[KnowledgeLink]string{}, relationships: map[string]KnowledgeLink{}, revision: "initial"}
	s.collections = map[string]KnowledgeCollection{}
	s.rules = map[string]KnowledgeRule{}
	s.lastWrite = map[[2]string]string{}
	s.undone = map[string]bool{}
	if at == "initial" {
		return s, nil
	}
	for _, e := range j.Events {
		if err := s.apply(e); err != nil {
			return nil, err
		}
		if e.Revision == at {
			return s, nil
		}
	}
	if at != "" {
		return nil, errors.New("unknown knowledge revision")
	}
	return s, nil
}

func knowledgeIdentity(box, id string) (KnowledgeObject, error) {
	if !knowledgeID(id) {
		return KnowledgeObject{}, ErrInvalidID
	}
	if kind, _, typed := strings.Cut(id, ":"); typed {
		objects, err := knowledgeResources(box, kind, "")
		if err != nil {
			return KnowledgeObject{}, err
		}
		for _, o := range objects {
			if o.ID == id {
				return o, nil
			}
		}
		return KnowledgeObject{}, ErrBlockNotFound
	}
	if id == box {
		return KnowledgeObject{ID: id, Kind: "notebook", Title: (&Box{ID: id}).GetConf().Name}, nil
	}
	bt := treenode.GetBlockTreeInBox(id, box)
	if bt == nil || bt.BoxID != box {
		return KnowledgeObject{}, ErrBlockNotFound
	}
	return knowledgeBlock(bt), nil
}

func knowledgeBlock(bt *treenode.BlockTree) KnowledgeObject {
	kind := "block"
	if bt.ID == bt.RootID {
		kind = "document"
	}
	return KnowledgeObject{ID: bt.ID, Kind: kind, Document: bt.RootID, Title: bt.HPath}
}

func knowledgeTitles(box string, objects []KnowledgeObject) {
	index := map[string][]int{}
	var ids []string
	for i, o := range objects {
		id := o.ID
		if o.Kind == "card" {
			id = o.Parent
		} else if o.Kind != "block" {
			continue
		}
		if index[id] == nil {
			ids = append(ids, id)
		}
		index[id] = append(index[id], i)
	}
	apply := func(id, content string) {
		label := []rune(strings.TrimSpace(content))
		if len(label) == 0 {
			return
		}
		if len(label) > 100 {
			label = label[:100]
		}
		for _, i := range index[id] {
			objects[i].Title = string(label)
		}
		delete(index, id)
	}
	for _, b := range sql.GetBlocksInBox(ids, box) {
		if b == nil || b.Box != box {
			continue
		}
		apply(b.ID, b.Content)
	}
	// The search index may still be catching up immediately after a card
	// transaction. Resolve a single selection from the saved native tree.
	if len(objects) == 1 && len(index) == 1 {
		bt := treenode.GetBlockTreeInBox(objects[0].Document, box)
		if bt == nil || bt.BoxID != box {
			return
		}
		raw, err := readCurrentDocVersionDataLocked(bt)
		if err != nil {
			return
		}
		tree, err := parseDocVersionTree(raw, bt.RootID)
		if err != nil {
			return
		}
		if node := treenode.GetNodeInTree(tree, ids[0]); node != nil {
			apply(ids[0], node.Content())
		}
	}
}

func (s *knowledgeState) project(box string, o KnowledgeObject) KnowledgeObject {
	return s.projectLocal(box, o, "")
}

func (s *knowledgeState) projectLocal(box string, o KnowledgeObject, collection string) KnowledgeObject {
	o.Properties = map[string]any{}
	o.Origins = map[string]string{}
	o.Links = []KnowledgeLink{}
	o.TypeID = s.types[o.ID]
	s.applyDefaults(&o)
	for _, source := range []string{box, o.Document, o.Parent, o.ID} {
		for id, value := range s.values[source] {
			if source == o.ID || s.fields[id].Inherit {
				o.Properties[id] = value
				o.Origins[id] = source
			}
		}
	}
	for edge, id := range s.edges[o.ID] {
		edge.ID = id
		o.Links = append(o.Links, edge)
	}
	slices.SortFunc(o.Links, func(a, b KnowledgeLink) int { return strings.Compare(a.Field+a.From+a.To, b.Field+b.From+b.To) })
	if collection != "" {
		values := s.values[localKey(collection, o.ID)]
		for _, id := range s.collections[collection].LocalFields {
			if value, ok := values[id]; ok {
				o.Properties[id] = value
				o.Origins[id] = "collection:" + collection
			}
		}
	}
	s.calculate(&o)
	return o
}

func validKnowledgeValue(kind string, value any) bool {
	switch v := value.(type) {
	case string:
		if kind == "date" {
			_, err := time.Parse("2006-01-02", v)
			return err == nil
		}
		return kind == "text" && len(v) <= 65536 && !strings.ContainsRune(v, 0)
	case bool:
		return kind == "boolean"
	case float64:
		return kind == "number" && !math.IsNaN(v) && math.Abs(v) <= 9007199254740991
	}
	return false
}

func (s *knowledgeState) change(req KnowledgeRequest, source string) (KnowledgeEvent, error) {
	if req.Revision != s.revision {
		return KnowledgeEvent{}, errors.New("knowledge changed; refresh before saving")
	}
	field, exists := s.fields[req.Field.ID]
	if slices.Contains([]string{"set", "clear", "link", "unlink"}, req.Action) && !exists {
		return KnowledgeEvent{}, errors.New("unknown property")
	}
	event := KnowledgeEvent{Revision: rand.Text(), Time: time.Now().UTC(), Source: source, Action: req.Action, Object: req.Object, Field: field}
	if req.CollectionID != "" && (req.Action == "set" || req.Action == "clear") {
		if c, ok := s.collections[req.CollectionID]; !ok || len(c.LocalFields) > 0 {
			return event, errors.New("use set_local or clear_local for a collection; omit collectionID to edit the source")
		}
	}
	switch req.Action {
	case "save_template":
		t, err := s.templateChange(req)
		if err != nil {
			return event, err
		}
		event.Template = t
	case "save_editor_layout":
		if req.EditorLayout == nil || !req.EditorLayout.valid() {
			return event, errors.New("invalid editor layout")
		}
		event.EditorLayout = req.EditorLayout
	case "save_database_action":
		action, err := s.actionChange(req, source)
		if err != nil {
			return event, err
		}
		event.DatabaseAction = action
	case "save_record_layout":
		layout, err := s.recordLayoutChange(req)
		if err != nil {
			return event, err
		}
		event.RecordLayout = layout
	case "save_project":
		if req.Project == nil || req.Project.Revision == "" || req.Project.Move != "" || req.Project.Days != 0 || req.Project.Advance || req.Project.Cascade {
			return event, errors.New("save a field mapping with its database revision, without schedule edits")
		}
		obj, err := s.identity(req.Notebook, req.Object)
		if err != nil {
			return event, err
		}
		if _, err = databaseProject(req.Notebook, obj, req.Project); err != nil {
			return event, err
		}
		mapping := *req.Project
		mapping.Revision = ""
		event.Project = &mapping
	case "time_change":
		return s.timeChange(req, event)
	case "set_local", "clear_local":
		return s.localChange(req, event)
	case "editorial":
		m, err := s.editorialChange(req, event)
		if err != nil {
			return KnowledgeEvent{}, err
		}
		event.Manuscript = m
		event.Object = req.Notebook
		event.Field = KnowledgeField{}
	case "save_manuscript":
		m, err := s.manuscriptChange(req)
		if err != nil {
			return KnowledgeEvent{}, err
		}
		event.Manuscript = m
		event.Object = req.Notebook
		event.Field = KnowledgeField{}
	case "capture":
		if err := s.captureChange(req, &event); err != nil {
			return KnowledgeEvent{}, err
		}
	case "save_workspace":
		w, err := s.workspaceChange(req)
		if err != nil {
			return KnowledgeEvent{}, err
		}
		event.Workspace = w
		event.Object = req.Notebook
		event.Field = KnowledgeField{}
	case "access":
		if source != "local-ui" || req.Access == nil || !req.Access.valid() {
			return KnowledgeEvent{}, errors.New("choose access levels in the desktop editor")
		}
		event.Access = req.Access
		event.Object = req.Notebook
		event.Field = KnowledgeField{}
	case "rule":
		if req.Rule == nil {
			return KnowledgeEvent{}, errors.New("rule required")
		}
		rule := *req.Rule
		rule.Name = strings.TrimSpace(rule.Name)
		if rule.ID == "" {
			rule.ID = ast.NewNodeID()
		} else if s.rules[rule.ID].ID == "" {
			return KnowledgeEvent{}, errors.New("unknown automation")
		}
		if rule.Trigger == "schedule" && !rule.Disabled {
			prior := s.rules[rule.ID]
			if !prior.Disabled {
				return event, errors.New("save the schedule disabled and preview it before activation")
			}
			prior.Disabled = false
			if !reflect.DeepEqual(prior, rule) {
				return event, errors.New("save schedule changes disabled before reviewing")
			}
			_, plan, err := s.plan(KnowledgeRequest{Notebook: req.Notebook, RuleID: rule.ID}, source)
			if err != nil {
				return event, err
			}
			if req.Plan != plan {
				return event, errors.New("preview the saved schedule before activation")
			}
		}
		event.Rule = &rule
		event.Field = KnowledgeField{}
	case "run":
		run, plan, err := s.plan(req, source)
		if err != nil {
			return KnowledgeEvent{}, err
		}
		if plan != req.Plan {
			return KnowledgeEvent{}, errors.New("automation preview changed; preview again")
		}
		if len(run.Changes) == 0 {
			return KnowledgeEvent{}, errors.New("no changes to apply")
		}
		run.ID = event.Revision
		event.Field = KnowledgeField{}
		event.Runs = []KnowledgeRun{run}
	case "collection":
		collection, err := s.collectionChange(req)
		if err != nil {
			return KnowledgeEvent{}, err
		}
		event.Collection = collection
		for _, r := range s.rules {
			if r.CollectionID == collection.ID && r.Trigger == "schedule" && !r.Disabled {
				return event, errors.New("disable scheduled rules before changing their collection")
			}
		}
		event.Field = KnowledgeField{}
	case "schema":
		if req.Schema == nil {
			return KnowledgeEvent{}, errors.New("schema required")
		}
		schema := *req.Schema
		schema.Name = strings.TrimSpace(schema.Name)
		schema.Role = strings.TrimSpace(schema.Role)
		if schema.ID == "" {
			schema.ID = ast.NewNodeID()
		} else if s.schemas[schema.ID].ID == "" {
			return KnowledgeEvent{}, errors.New("unknown schema ID")
		}
		event.Schema = &schema
		event.Field = KnowledgeField{}
	case "assign":
		event.TypeID = req.TypeID
		event.Field = KnowledgeField{}
	case "define":
		next := req.Field
		next.Formula = strings.TrimSpace(next.Formula)
		next.Name = strings.TrimSpace(next.Name)
		if next.Name == "" || len(next.Name) > 160 || !slices.Contains([]string{"text", "number", "boolean", "date", "relation"}, next.Type) || next.Type == "relation" && next.Inherit {
			return KnowledgeEvent{}, errors.New("invalid field definition")
		}
		if next.ID == "" {
			next.ID = ast.NewNodeID()
		} else if !exists || next.Type != field.Type {
			return KnowledgeEvent{}, errors.New("field type cannot change")
		}
		for _, f := range s.fields {
			if f.ID != next.ID && strings.EqualFold(f.Name, next.Name) {
				return KnowledgeEvent{}, errors.New("field name already exists")
			}
		}
		event.Field = next
	case "set", "clear":
		if field.Formula != "" {
			return KnowledgeEvent{}, errors.New("computed fields are read-only")
		}
		if field.Type == "relation" {
			return KnowledgeEvent{}, errors.New("use link or unlink for relationships")
		}
		if req.Action == "set" {
			if !validKnowledgeValue(field.Type, req.Value) {
				return KnowledgeEvent{}, errors.New("value does not match field type")
			}
			event.Value = req.Value
		} else if _, ok := s.values[req.Object][field.ID]; !ok {
			return KnowledgeEvent{}, errors.New("no explicit value to clear")
		}
	case "link", "unlink":
		if field.Type != "relation" || req.Target == req.Object || !knowledgeID(req.Target) || strings.HasPrefix(req.Object, "relationship:") || strings.HasPrefix(req.Target, "relationship:") {
			return KnowledgeEvent{}, errors.New("invalid relationship")
		}
		if req.Action == "link" {
			if _, err := s.identity(req.Notebook, req.Target); err != nil {
				return KnowledgeEvent{}, err
			}
		}
		if (s.edges[req.Object][KnowledgeLink{Field: field.ID, From: req.Object, To: req.Target}] != "") == (req.Action == "link") {
			return KnowledgeEvent{}, errors.New("relationship already in requested state")
		}
		event.Target = req.Target
		event.RelationshipID = s.edges[req.Object][KnowledgeLink{Field: field.ID, From: req.Object, To: req.Target}]
		if req.Action == "link" {
			event.RelationshipID = knowledgeRelationshipID(event.Revision)
		}
	default:
		return KnowledgeEvent{}, errors.New("unknown knowledge action")
	}
	return event, nil
}

func Knowledge(req KnowledgeRequest, source string) (*KnowledgeResult, error) {
	write := !KnowledgeRead(req.Action)
	review := req.Action == "preview_change" || req.Action == "apply_change"
	if review {
		if req.At != "" || !slices.Contains([]string{"set", "clear", "set_local", "clear_local", "link", "unlink", "assign"}, req.Operation) {
			return nil, errors.New("select a live property, relationship or type change")
		}
		if write && req.Plan == "" {
			return nil, errors.New("preview this change before applying")
		}
		if (req.Operation == "set_local" || req.Operation == "clear_local") != (req.CollectionID != "") {
			return nil, errors.New("only local changes take a collection ID")
		}
		if req.Operation != "link" && req.Operation != "unlink" && req.Target != "" {
			return nil, errors.New("only relationships take a target")
		}
		if req.Operation == "assign" {
			req.Field = KnowledgeField{}
		}
		req.Action = req.Operation
	}
	if write {
		if util.ReadOnly || req.At != "" {
			return nil, errors.New("cannot edit a read-only version")
		}
		release, err := util.TryWorkspaceWrite()
		if err != nil {
			return nil, err
		}
		defer release()
	}
	if !ast.IsNodeIDPattern(req.Notebook) {
		return nil, ErrInvalidID
	}
	// The block tree is published before the text index. Finish pending
	// indexing before taking notebook locks so new passages are searchable.
	if req.Action == "embed_sources" || req.Action == "health" {
		sql.FlushQueue()
	}
	knowledgeLock.Lock()
	defer knowledgeLock.Unlock()
	box := req.Notebook
	HoldBoxReadLock(box)
	locked := true
	defer func() {
		if locked {
			ReleaseBoxReadLock(box)
		}
	}()
	path, err := knowledgePath(box)
	if err != nil {
		return nil, err
	}
	if IsEncryptedBox(box) && !IsBoxUnlocked(box) {
		return nil, errors.New("unlock notebook first")
	}
	if req.Action == "editor_layout" {
		return readEditorLayout(path, req, source)
	}
	j, err := readKnowledge(path, box)
	if err != nil {
		return nil, err
	}
	access, err := j.access()
	if err != nil {
		return nil, err
	}
	if !access.allows(source, req.Action) {
		return nil, errors.New("notebook knowledge access denied")
	}
	if req.Action == "openai_status" || req.Action == "openai_grant" || req.Action == "openai_grant_document" || req.Action == "openai_grant_full" || req.Action == "openai_revoke" {
		if source != "local-ui" || req.At != "" {
			return nil, errors.New("use the local desktop to manage connections")
		}
		return connectorControl(req, access)
	}
	if req.Action == "resume_kit" {
		return resumeKit(path, j)
	}
	if write && req.Action != "access" {
		if _, e := os.Lstat(kitPath(box)); !os.IsNotExist(e) {
			return nil, errors.New("resume pending workspace kit before editing notebook metadata")
		}
	}
	if req.Action == "create_database" {
		return createNotebookDatabase(req)
	}
	if req.Action == "embed_sources" {
		res := &KnowledgeResult{Notebook: box, Client: source, Access: access}
		return res, passageSources(req, res)
	}
	if req.Action == "embed" || req.Action == "preview_embed" || req.Action == "apply_embed" {
		res := &KnowledgeResult{Notebook: box, Client: source, Access: access}
		if req.Action != "apply_embed" {
			return res, readReusableEmbed(req, res)
		}
		ReleaseBoxReadLock(box)
		locked = false
		return res, writeReusableEmbed(req, res)
	}
	if req.Action == "tasks" || req.Action == "set_task" {
		res := &KnowledgeResult{Notebook: box, Client: source, Access: access}
		if req.Action == "tasks" {
			return res, workspaceTasks(req, res)
		}
		// File transactions acquire their own notebook lifecycle lock.
		ReleaseBoxReadLock(box)
		locked = false
		return res, writeWorkspaceTask(req, res)
	}
	s, err := j.replay(req.At)
	if err != nil {
		return nil, err
	}
	var filing *CaptureDocument
	if req.Action == "preview_capture" || req.Action == "file_capture" {
		res := &KnowledgeResult{Notebook: box, Revision: s.revision, Client: source, Access: access}
		if err = s.captureDocument(req, res); err != nil {
			return nil, err
		}
		if !write {
			return res, nil
		}
		filing = res.CaptureDocument
		if !filing.Resume {
			ReleaseBoxReadLock(box)
			locked = false
			err = createReviewedDocument(filing.tree(box))
			if err != nil {
				return nil, err
			}
			HoldBoxReadLock(box)
			locked = true
			if _, err = knowledgePath(box); err != nil {
				return nil, err
			}
			current, readErr := readKnowledge(path, box)
			if readErr != nil || len(current.Events) == 0 || current.Events[len(current.Events)-1].Revision != s.revision {
				return nil, errors.New("document saved; refresh the inbox to finish filing")
			}
			if exists, checkErr := filing.existing(box); checkErr != nil || !exists {
				return nil, errors.New("document saved; inspect the document before filing")
			}
		}
		c := *s.captures[req.Object]
		c.State, c.FiledUnder = "filed", filing.ID
		req.Action, req.Capture = "capture", &c
	}
	if req.Action == "preview_template" || req.Action == "create_from_template" {
		res := &KnowledgeResult{Notebook: box, Revision: s.revision, Client: source, Access: access}
		tree, err := s.prepareTemplate(req, res)
		if err != nil {
			return nil, err
		}
		if write {
			ReleaseBoxReadLock(box)
			locked = false
			if err = createReviewedDocument(tree); err != nil {
				return nil, err
			}
			res.Plan = ""
		}
		return res, nil
	}
	if req.Action == "save_dashboard" || req.Action == "preview_dashboard" || req.Action == "dashboard_copies" || req.Action == "dashboard" && req.Dashboard.Copy != "" {
		return s.dashboardCopy(req, source)
	}
	if req.Action == "export_kit" || req.Action == "preview_kit" || req.Action == "apply_kit" {
		return s.workspaceKit(req, source, path, j)
	}
	if req.Object == "" {
		req.Object = box
	}
	o, err := s.identity(box, req.Object)
	if err != nil {
		return nil, err
	}
	if req.Action == "save_editor_layout" && o.Kind != "document" && o.Kind != "notebook" {
		return nil, errors.New("choose a document or notebook for the editor layout")
	}
	if req.Action == "provenance" {
		return j.propertyChanges(req, source, s, o)
	}
	if req.Action == "record" || req.Action == "preview_record" || req.Action == "apply_record" {
		result, err := s.recordPage(req, o)
		if err == nil && req.Action == "record" && !util.ReadOnly && access.allows(source, "run") {
			for _, rule := range s.rules {
				c := s.collections[rule.CollectionID]
				if rule.Trigger != "button" || rule.Disabled || c.Archived || c.Query.DatabaseID != o.NativeID {
					continue
				}
				recordID := "record:" + o.NativeID + ":" + req.ItemID
				row := KnowledgeObject{ID: recordID, Kind: "record", Title: result.Record.Title, NativeID: req.ItemID, Parent: o.ID, Anchors: o.Anchors, Document: o.Document, BoundBlock: result.Record.Source}
				if s.inScope(c.Query, row) && c.Query.matches(s.projectLocal(box, row, c.ID)) {
					result.Record.Buttons = append(result.Record.Buttons, RecordButton{ID: rule.ID, Name: rule.Name})
				}
			}
			for _, a := range s.databaseActions[o.ID] {
				if a.Trigger != "button" || a.Disabled {
					continue
				}
				if a.validate(result.Record.fields) == nil && a.matches(result.Record.values, result.Record.failures) {
					result.Record.Buttons = append(result.Record.Buttons, RecordButton{ID: a.ID, Name: a.Name, Native: true})
				}
			}
			slices.SortFunc(result.Record.Buttons, func(a, b RecordButton) int { return strings.Compare(a.Name, b.Name) })
		}
		return result, err
	}
	if req.Action == "preview_cells" || req.Action == "apply_cells" {
		if req.At != "" || o.Kind != "database" || o.Unavailable || req.Batch == nil {
			return nil, errors.New("select a current database and batch")
		}
		if schema := req.Batch.Schema; schema != nil && schema.Lookup != nil {
			lookup := schema.Lookup
			if schema.Action != "create" || schema.Type != av.KeyTypeRollup || !ast.IsNodeIDPattern(lookup.DatabaseID) {
				return nil, errors.New("invalid lookup definition")
			}
			target, err := s.identity(box, "database:"+lookup.DatabaseID)
			if err != nil {
				return nil, err
			}
			description, err := describeDatabase(box, target, false)
			if err != nil {
				return nil, err
			}
			if description.Revision != lookup.Revision {
				return nil, av.ErrDatabaseChanged
			}
			if !slices.Contains(description.Operators[lookup.FieldID], lookup.Operator) {
				return nil, errors.New("unsupported lookup field or calculation")
			}
		}
		req.Batch.manage = access.allows(source, "define")
		req.Batch.source = source
		if req.Batch.ActionID != "" {
			if req.Action == "apply_cells" && !req.Batch.manage {
				return nil, errors.New("database action requires manage permission")
			}
			req.Batch.action = s.databaseActions[o.ID][req.Batch.ActionID]
			req.Batch.journal = s.revision
		}
		batch, err := editDatabaseCells(box, o.NativeID, req.Batch, req.Action == "apply_cells")
		if err != nil {
			return nil, err
		}
		return &KnowledgeResult{Notebook: box, Client: source, Revision: s.revision, Batch: batch}, nil
	}
	if req.Action == "database_spatial" || req.Action == "save_spatial_canvas" {
		if req.At != "" || o.Kind != "database" || o.Unavailable || req.Spatial == nil {
			return nil, errors.New("select an available live database")
		}
		view, err := databaseSpatial(req, o, source)
		if err != nil {
			return nil, err
		}
		if req.Action == "save_spatial_canvas" {
			if err = saveSpatialCanvas(box, view, req.Plan); err != nil {
				return nil, err
			}
		}
		return &KnowledgeResult{Notebook: box, Client: source, Revision: s.revision, Spatial: view}, nil
	}
	if req.Action == "database_project" {
		if req.At != "" {
			return nil, errors.New("select a database baseline, not a metadata revision")
		}
		if req.Project == nil {
			req.Project = s.projects[o.ID]
		}
		project, err := databaseProject(box, o, req.Project)
		if err != nil {
			return nil, err
		}
		return &KnowledgeResult{Notebook: box, Client: source, Revision: s.revision, Project: project}, nil
	}
	if req.Action == "preview_retire_checkpoint" || req.Action == "retire_checkpoint" {
		if o.Kind != "database" || o.Unavailable || req.At != "" {
			return nil, errors.New("select a live database")
		}
		impact, e := retireCheckpoint(box, o.NativeID, req.CheckpointID, source, req.Plan, write)
		if e != nil {
			return nil, e
		}
		return &KnowledgeResult{Notebook: box, Client: source, Revision: s.revision, Retention: impact}, nil
	}
	if req.Action == "verify_database_checkpoints" || req.Action == "recover_database_checkpoint" || req.Action == "rebuild_database_checkpoint" {
		if o.Kind != "database" || o.Unavailable || req.At != "" {
			return nil, errors.New("select a live database")
		}
		audit, e := auditCheckpoints(box, o.NativeID)
		if e != nil {
			return nil, e
		}
		res := &KnowledgeResult{Notebook: box, Client: source, Revision: s.revision}
		if write {
			recover := recoverCheckpoint
			if req.Action == "rebuild_database_checkpoint" {
				recover = rebuildCheckpoint
			}
			cp, e := recover(req, o.NativeID, audit)
			if e != nil {
				return nil, e
			}
			res.Checkpoint = &cp
		} else {
			res.CheckpointAudit = audit
		}
		return res, nil
	}
	if req.Action == "save_database_checkpoint" {
		if o.Kind != "database" || o.Unavailable || req.At != "" {
			return nil, errors.New("select a live database")
		}
		cp, err := retainDatabaseVersion(box, o.NativeID, req.CheckpointName, req.DatabaseRevision, req.HistoryCapture)
		if err != nil {
			return nil, err
		}
		return &KnowledgeResult{Notebook: box, Client: source, Revision: s.revision, Checkpoint: &cp}, nil
	}
	if req.Action == "database_report" {
		if req.At != "" {
			return nil, errors.New("select a database capture, not a metadata revision")
		}
		report, err := databaseReport(box, o, req.Report)
		if err != nil {
			return nil, err
		}
		return &KnowledgeResult{Notebook: box, Client: source, Revision: s.revision, Report: report}, nil
	}
	if req.Action == "preview_type" {
		if req.TypeID != "" && s.schemas[req.TypeID].ID == "" {
			return nil, errors.New("unknown object type")
		}
		s.types[o.ID] = req.TypeID
	}
	var runs []KnowledgeRun
	var impact *PropertyImpact
	if review {
		if !write && req.Revision == "" {
			req.Revision = s.revision
		}
		impact = &PropertyImpact{Operation: req.Action, Object: o.ID, Field: req.Field.ID, Target: req.Target, CollectionID: req.CollectionID, TypeID: req.TypeID}
		impact.before = s.projectLocal(box, o, req.CollectionID)
	}
	if write || review {
		if req.Action == "save_manuscript" && req.RestoreRevision != "" {
			previous, err := j.replay(req.RestoreRevision)
			if err != nil {
				return nil, err
			}
			m, ok := previous.manuscripts[req.ManuscriptID]
			if !ok || req.Manuscript != nil {
				return nil, errors.New("select a prior manuscript version")
			}
			if req.RestoreSection != "" {
				current, exists := s.manuscripts[m.ID]
				if !exists {
					return nil, errors.New("unknown current manuscript")
				}
				current.Sections = slices.Clone(current.Sections)
				matches := func(p ManuscriptSection) bool { return p.ID == req.RestoreSection }
				from := slices.IndexFunc(m.Sections, matches)
				if from < 0 {
					return nil, errors.New("section missing from selected version")
				}
				restored, err := current.restoreCitations(m, m.Sections[from])
				if err != nil {
					return nil, err
				}
				if to := slices.IndexFunc(current.Sections, matches); to >= 0 {
					current.Sections[to] = restored
				} else {
					if len(current.Sections) >= 1000 {
						return nil, errors.New("manuscript section limit reached")
					}
					current.Sections = slices.Insert(current.Sections, min(from, len(current.Sections)), restored)
				}
				m = current
			}
			req.Manuscript = &m
		} else if req.RestoreSection != "" {
			return nil, errors.New("select a manuscript revision to restore a section")
		}
		event, e := s.change(req, source)
		if e != nil {
			return nil, e
		}
		before := s.values[o.ID][event.Field.ID]
		if err = s.apply(event); err != nil {
			return nil, err
		}
		if event.Access != nil {
			access = *event.Access
		}
		var triggered []KnowledgeRun
		if event.Action != "set" || before != event.Value {
			triggered = s.triggered(box, o, event)
		}
		if len(triggered) > 0 && !access.allows(source, "run") {
			return nil, errors.New("change requires automation permission")
		}
		for _, run := range triggered {
			if err = s.recordRun(run); err != nil {
				return nil, err
			}
			event.Runs = append(event.Runs, run)
		}
		runs = event.Runs
		if review {
			plan, planErr := impact.finish(req, source, s.projectLocal(box, o, req.CollectionID), event)
			if planErr != nil {
				return nil, planErr
			}
			if !write {
				return &KnowledgeResult{Notebook: box, Client: source, Revision: req.Revision, Plan: plan, Impact: impact}, nil
			}
			if req.Plan != plan {
				return nil, errors.New("reviewed change no longer matches; preview again")
			}
		}
		j.Events = append(j.Events, event)
		if event.Manuscript != nil {
			req.ManuscriptID = event.Manuscript.ID
		}
		if event.Capture != nil {
			o = s.captureObject(event.Object)
		}
		if err = j.save(path); err != nil {
			if filing != nil {
				return nil, errors.New("document saved; refresh the inbox to finish filing")
			}
			return nil, err
		}
		if event.Access != nil {
			applyConnectorAccess(box, event.Access.MCP)
		}
	}
	result := &KnowledgeResult{Access: access, Client: source, Notebook: box, Revision: s.revision, Fields: []KnowledgeField{}, Objects: []KnowledgeObject{}}
	result.Impact = impact
	result.CaptureDocument = filing
	if req.Action == "templates" || req.Action == "save_template" {
		if write {
			req.Document = ""
		}
		return result, s.templateList(req, result)
	}
	if req.Action == "save_editor_layout" {
		result.EditorLayout = s.editorLayout(box, o.ID)
		util.BroadcastByType("protyle", "editorLayout", 0, "", o.ID)
		return result, nil
	}
	result.Workspace = s.workspace
	result.Workspace.normalizeLists()
	if req.Action == "time_change" || req.Action == "time_log" {
		result.TimeLog = s.timeLog()
		return result, nil
	}
	if req.Action == "dashboard" {
		result.Widgets, err = s.dashboard(req)
		return result, err
	}
	if req.Action == "save_database_action" {
		result.Database = &DatabaseDescription{ID: o.NativeID, Actions: []DatabaseAction{*j.Events[len(j.Events)-1].DatabaseAction}}
		return result, nil
	}
	if req.Action == "save_record_layout" {
		result.Database = &DatabaseDescription{ID: o.NativeID, RecordLayout: s.recordLayouts[o.ID]}
		return result, nil
	}
	if req.Action == "save_project" {
		result.Database = &DatabaseDescription{ID: o.NativeID, Project: s.projects[o.ID]}
		return result, nil
	}
	if req.Action == "describe_database" || req.Action == "memberships" {
		if req.At != "" {
			return nil, errors.New("native database discovery is current-only; select a captured history version instead")
		}
		if req.Action == "describe_database" {
			result.Database, err = describeDatabase(box, o, req.IncludeItems)
			if err == nil {
				result.Database.Project = s.projects[o.ID]
				result.Database.RecordLayout = s.recordLayouts[o.ID]
				for _, a := range s.databaseActions[o.ID] {
					result.Database.Actions = append(result.Database.Actions, a)
				}
				slices.SortFunc(result.Database.Actions, func(a, b DatabaseAction) int { return strings.Compare(a.Name, b.Name) })
			}
			if err == nil && req.IncludeIncoming {
				err = result.Database.inspectIncoming(box)
			}
			if err == nil && req.IncludeLinks && result.Database.ID != "" {
				links, scanErr := nativeDatabaseLinks(box)
				if scanErr != nil {
					return nil, scanErr
				}
				prefix := "record:" + result.Database.ID + ":"
				for _, link := range links {
					if strings.HasPrefix(link.From, prefix) || strings.HasPrefix(link.To, prefix) {
						result.Database.Links = append(result.Database.Links, link)
					}
				}
			}
		} else {
			result.Objects, err = databaseMemberships(box, o)
			result.Total = len(result.Objects)
		}
		return result, err
	}
	if req.Action == "manuscripts" || req.Action == "save_manuscript" || req.Action == "editorial" {
		if err := s.manuscriptResult(req, result); err != nil {
			return nil, err
		}
		for _, e := range j.Events {
			if req.At == "initial" {
				break
			}
			if e.Manuscript != nil && e.Manuscript.ID == req.ManuscriptID {
				e.Manuscript = nil
				result.History = append(result.History, e)
			}
			if e.Revision == req.At {
				break
			}
		}
		slices.Reverse(result.History)
		return result, nil
	}
	if req.Action == "health" {
		result.Health, err = s.health(req)
		return result, err
	}
	if req.Action == "workspace" || req.Action == "save_workspace" {
		for _, e := range j.Events {
			if req.At == "initial" {
				break
			}
			if e.Workspace != nil {
				e.Workspace.normalizeLists()
				e.Manuscript = nil
				result.History = append(result.History, e)
			}
			if e.Revision == req.At {
				break
			}
		}
		slices.Reverse(result.History)
		for _, id := range s.workspace.targets() {
			result.Destinations = append(result.Destinations, s.destination(box, id))
		}
	}
	if req.Action == "home" {
		if id := s.workspace.Home; !s.workspace.Paused && id != "" && id != "dashboard" {
			result.Destinations = []WorkspaceDestination{s.destination(box, id)}
		}
		return result, nil
	}
	result.Rules = []KnowledgeRule{}
	for _, r := range s.rules {
		result.Rules = append(result.Rules, r)
	}
	slices.SortFunc(result.Rules, func(a, b KnowledgeRule) int { return strings.Compare(a.Name, b.Name) })
	result.Runs = runs
	if req.Action == "preview_run" {
		run, plan, err := s.plan(req, source)
		if err != nil {
			return nil, err
		}
		result.Runs = []KnowledgeRun{run}
		result.Plan = plan
	}
	if req.Action == "runs" {
		for i := len(s.runs) - 1; i >= 0; i-- {
			r := s.runs[i]
			if req.RuleID == "" || req.RuleID == r.Rule {
				result.Runs = append(result.Runs, r)
			}
		}
	}
	if req.Action == "preview_formula" {
		req.Action, req.Revision = "define", s.revision
		if strings.TrimSpace(req.Field.Formula) == "" {
			return nil, errors.New("formula required")
		}
		event, err := s.change(req, source)
		if err != nil {
			return nil, err
		}
		if err = s.apply(event); err != nil {
			return nil, err
		}
		result.PreviewID = event.Field.ID
	}
	result.Schemas = []KnowledgeSchema{}
	result.Collections = []KnowledgeCollection{}
	for _, c := range s.collections {
		result.Collections = append(result.Collections, c)
	}
	slices.SortFunc(result.Collections, func(a, b KnowledgeCollection) int { return strings.Compare(a.Name, b.Name) })
	for _, schema := range s.schemas {
		result.Schemas = append(result.Schemas, schema)
	}
	slices.SortFunc(result.Schemas, func(a, b KnowledgeSchema) int { return strings.Compare(a.Name, b.Name) })
	for _, field := range s.fields {
		result.Fields = append(result.Fields, field)
	}
	slices.SortFunc(result.Fields, func(a, b KnowledgeField) int { return strings.Compare(a.Name, b.Name) })
	if req.Action == "query" {
		return s.query(req, result)
	}
	local := ""
	if req.Action == "get" || req.Action == "history" || req.Action == "set_local" || req.Action == "clear_local" {
		local = req.CollectionID
		if local != "" && s.collections[local].ID == "" {
			return nil, errors.New("unknown local field collection")
		}
	}
	result.Objects = append(result.Objects, s.projectLocal(box, o, local))
	knowledgeTitles(box, result.Objects)
	result.Total = 1
	if req.Action == "history" {
		// Keep the unpaged contract for existing clients. Page through the
		// replayed prefix, not the current tip, without copying skipped entries.
		paged := req.Page != 0 || req.PageSize != 0
		if req.Page < 0 || req.Page > 1000000 || req.PageSize < 0 || req.PageSize > 100 {
			return nil, errors.New("invalid history page or size")
		}
		if req.Page > 1 && req.At == "" {
			return nil, errors.New("use at with the first page revision")
		}
		if paged {
			result.Total = 0
			if req.PageSize == 0 {
				req.PageSize = 25
			}
		}
		page := max(1, req.Page)
		start := (page - 1) * req.PageSize
		end := len(j.Events)
		if req.At == "initial" {
			end = 0
		} else if req.At != "" {
			end = slices.IndexFunc(j.Events, func(e KnowledgeEvent) bool { return e.Revision == req.At }) + 1
		}
		for i := end - 1; i >= 0; i-- {
			e := j.Events[i]
			if req.Kind == "capture" && (e.Capture == nil || e.Object != o.ID) {
				continue
			}
			if e.Object == o.ID || e.Target == o.ID || e.Action == "link" && o.ID == knowledgeRelationshipID(e.Revision) || e.Action == "define" || e.Action == "schema" || e.Action == "collection" || e.Action == "rule" || e.Field.Inherit && (e.Object == box || e.Object == o.Document || e.Object == o.Parent) || slices.ContainsFunc(e.Runs, func(run KnowledgeRun) bool {
				return slices.ContainsFunc(run.Changes, func(change KnowledgeEffect) bool {
					return change.Object == o.ID || s.fields[change.Field].Inherit && (change.Object == box || change.Object == o.Document || change.Object == o.Parent)
				})
			}) {
				if paged {
					result.Total++
					if result.Total <= start || len(result.History) >= req.PageSize {
						continue
					}
				}
				if e.Action == "link" {
					e.RelationshipID = knowledgeRelationshipID(e.Revision)
				}
				e.Manuscript = nil
				result.History = append(result.History, e)
			}
		}
		if paged && result.Total > start+req.PageSize {
			result.NextPage = page + 1
		}
	}
	return result, nil
}

func (s *knowledgeState) query(req KnowledgeRequest, result *KnowledgeResult) (*KnowledgeResult, error) {
	q := KnowledgeQuery{Kind: req.Kind, TypeID: req.TypeID, Search: req.Search, Document: req.Document}
	if req.CollectionID != "" {
		c, ok := s.collections[req.CollectionID]
		if !ok || req.Query != nil {
			return nil, errors.New("unknown or ambiguous collection")
		}
		q = s.collectionQuery(c)
	} else if req.Query != nil {
		q = *req.Query
	}
	if err := s.validateQuery(q); err != nil {
		return nil, err
	}
	if req.IncludeSources && (q.Kind != "record" || req.At != "") {
		return nil, errors.New("source projection requires current record scope")
	}
	if req.Drill != nil {
		if err := s.validateQuery(KnowledgeQuery{Filters: []KnowledgeFilter{*req.Drill}}); err != nil {
			return nil, err
		}
	}
	req.Document, req.Kind, req.Search, req.TypeID = q.Document, q.Kind, q.Search, q.TypeID
	if req.Page < 0 || req.Page > 1000000 {
		return nil, errors.New("invalid page")
	}
	if req.Field.ID != "" {
		f, ok := s.fields[req.Field.ID]
		if !ok || req.Value != nil && !validKnowledgeValue(f.Type, req.Value) {
			return nil, errors.New("invalid field filter")
		}
	}
	box := req.Notebook
	start := max(req.Page-1, 0) * 100
	result.Summary = &KnowledgeSummary{}
	groups := map[knowledgeBucket]int{}
	var hits []knowledgeHit
	add := func(o KnowledgeObject) {
		if req.Drill != nil && !req.Drill.matches(o) {
			return
		}
		if id := req.Field.ID; id != "" {
			if s.fields[id].Type == "relation" {
				if !slices.ContainsFunc(o.Links, func(l KnowledgeLink) bool {
					return l.Field == id && l.From == o.ID && (req.Target == "" || l.To == req.Target)
				}) {
					return
				}
			} else if v, ok := o.Properties[id]; !ok || req.Value != nil && v != req.Value {
				return
			}
		}
		result.Summary.add(o, q.Measure)
		if q.Group != "" {
			key := knowledgeBucket{o.Properties[q.Group], o.Errors[q.Group] != ""}
			idx, ok := groups[key]
			if !ok {
				idx = len(result.Groups)
				groups[key] = idx
				result.Groups = append(result.Groups, KnowledgeSummary{Key: key.key, GroupError: key.failed})
			}
			result.Groups[idx].add(o, q.Measure)
		}
		if q.Order != "" {
			identity := o
			identity.Properties, identity.Origins, identity.Links, identity.Errors, identity.FieldOrder = nil, nil, nil, nil, nil
			hits = append(hits, knowledgeHit{identity, o.Properties[q.Order]})
		} else if result.Total >= start && len(result.Objects) < 100 {
			result.Objects = append(result.Objects, o)
		}
		result.Total++
	}
	if err := s.scanKnowledge(box, q, add); err != nil {
		return nil, err
	}
	slices.SortStableFunc(result.Groups, func(a, b KnowledgeSummary) int { return compareKnowledge(a.Key, b.Key) })
	if start < len(hits) {
		q.orderHits(hits)
		for _, hit := range hits[start:min(start+100, len(hits))] {
			result.Objects = append(result.Objects, s.projectLocal(box, hit.object, q.LocalCollectionID))
		}
	}
	// Resolve only the visible page and keep source and membership values
	// separate, even when both objects define the same property.
	if req.IncludeSources {
		for i := range result.Objects {
			record := &result.Objects[i]
			if record.BoundBlock == "" {
				continue
			}
			source, err := knowledgeIdentity(box, record.BoundBlock)
			if err != nil {
				return nil, err
			}
			source = s.project(box, source)
			record.BoundSource = &source
		}
	}
	knowledgeTitles(box, result.Objects)
	return result, nil
}
