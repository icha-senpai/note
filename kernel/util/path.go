// Scribli - Refactor your thinking
// Copyright (c) 2020-present, Scribli
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License
// along with this program.  If not, see <https://www.gnu.org/licenses/>.

package util

import (
	"bytes"
	"io/fs"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"

	"github.com/icha-senpai/note/third_party/forks/filelock"
	"github.com/icha-senpai/note/third_party/forks/gulu"
	"github.com/icha-senpai/note/third_party/forks/logging"
)

var (
	SSL       = false
	UserAgent = "Scribli/" + Ver

	invisibleCharsReplacer = strings.NewReplacer(
		"\u200b", "",
		"\u200c", "",
		"\u200d", "",
	)
)

func TrimSpaceInPath(p string) string {
	parts := strings.Split(p, "/")
	for i, part := range parts {
		parts[i] = strings.TrimSpace(part)
	}
	return strings.Join(parts, "/")
}

func GetTreeID(treePath string) string {
	if strings.Contains(treePath, "\\") {
		return strings.TrimSuffix(filepath.Base(treePath), ".sy")
	}
	return strings.TrimSuffix(path.Base(treePath), ".sy")
}

func ShortPathForBootingDisplay(p string) string {
	if 25 > len(p) {
		return p
	}
	p = strings.TrimSuffix(p, ".sy")
	p = path.Base(p)
	return p
}

var LocalIPs []string

func GetServerAddrs() (ret []string) {
	ret = GetPrivateIPv4s()

	ret = append(ret, LocalHost)
	ret = gulu.Str.RemoveDuplicatedElem(ret)

	for i := range ret {
		ret[i] = "http://" + ret[i] + ":" + ServerPort
	}
	return
}

func isRunningInDockerContainer() bool {
	if _, runInContainer := os.LookupEnv("RUN_IN_CONTAINER"); runInContainer {
		return true
	}
	if _, err := os.Stat("/.dockerenv"); err == nil {
		return true
	}
	return false
}

func IsRelativePath(dest string) bool {
	if 1 > len(dest) {
		return true
	}

	if '/' == dest[0] {
		return false
	}

	lowerDest := strings.ToLower(dest)
	if strings.HasPrefix(lowerDest, "mailto:") ||
		strings.HasPrefix(lowerDest, "tel:") ||
		strings.HasPrefix(lowerDest, "sms:") {
		return false
	}
	return !strings.Contains(dest, ":/") && !strings.Contains(dest, ":\\")
}

func TimeFromID(id string) (ret string) {
	if 14 > len(id) {
		logging.LogWarnf("invalid id [%s], stack [\n%s]", id, logging.ShortStack())
		return time.Now().Format("20060102150405")
	}
	ret = id[:14]
	return
}

func NodeIDByTime(t time.Time) string {
	return t.Format("20060102150405") + "-" + RandString(7)
}

func GetChildDocDepth(treeAbsPath string) (ret int) {
	dir := strings.TrimSuffix(treeAbsPath, ".sy")
	if !gulu.File.IsDir(dir) {
		return
	}

	baseDepth := strings.Count(filepath.ToSlash(treeAbsPath), "/")
	depth := 1
	filelock.Walk(dir, func(path string, d fs.DirEntry, err error) error {
		p := filepath.ToSlash(path)
		currentDepth := strings.Count(p, "/")
		if depth < currentDepth {
			depth = currentDepth
		}
		return nil
	})
	ret = depth - baseDepth
	return
}

func NormalizeConcurrentReqs(concurrentReqs int, provider int) int {
	switch provider {
	case 0: // Scribli
		switch {
		case concurrentReqs < 1:
			concurrentReqs = 8
		case concurrentReqs > 16:
			concurrentReqs = 16
		default:
		}
	case 2: // S3
		switch {
		case concurrentReqs < 1:
			concurrentReqs = 8
		case concurrentReqs > 16:
			concurrentReqs = 16
		default:
		}
	case 3: // WebDAV
		switch {
		case concurrentReqs < 1:
			concurrentReqs = 1
		case concurrentReqs > 16:
			concurrentReqs = 16
		default:
		}
	case 4: // Local File System
		switch {
		case concurrentReqs < 1:
			concurrentReqs = 16
		case concurrentReqs > 1024:
			concurrentReqs = 1024
		default:
		}
	}
	return concurrentReqs
}

func NormalizeTimeout(timeout int) int {
	if 7 > timeout {
		if 1 > timeout {
			return 60
		}
		return 7
	}
	if 300 < timeout {
		return 300
	}
	return timeout
}

func NormalizeEndpoint(endpoint string) string {
	endpoint = invisibleCharsReplacer.Replace(endpoint)
	endpoint = strings.TrimSpace(endpoint)
	if "" == endpoint {
		return ""
	}
	endpoint = strings.Replace(endpoint, "http://http(s)://", "https://", 1)
	endpoint = strings.Replace(endpoint, "http(s)://", "https://", 1)
	if !strings.HasPrefix(endpoint, "http://") && !strings.HasPrefix(endpoint, "https://") {
		endpoint = "http://" + endpoint
	}
	if idx := strings.Index(endpoint, "://"); 0 <= idx {
		head := endpoint[:idx+len("://")]
		tail := endpoint[idx+len("://"):]
		for strings.Contains(tail, "//") {
			tail = strings.ReplaceAll(tail, "//", "/")
		}
		endpoint = head + tail
	}
	endpoint = strings.TrimSpace(endpoint)
	if !strings.HasSuffix(endpoint, "/") {
		endpoint = endpoint + "/"
	}
	return endpoint
}

func NormalizeLocalPath(endpoint string) string {
	endpoint = strings.TrimSpace(endpoint)
	if "" == endpoint {
		return ""
	}
	endpoint = filepath.ToSlash(filepath.Clean(endpoint))
	if !strings.HasSuffix(endpoint, "/") {
		endpoint = endpoint + "/"
	}
	return endpoint
}

func FilterMoveDocFromPaths(fromPaths []string, toPath string) (ret []string) {
	tmp := FilterSelfChildDocs(fromPaths)
	for _, fromPath := range tmp {
		fromDir := strings.TrimSuffix(fromPath, ".sy")
		if strings.HasPrefix(toPath, fromDir) {
			continue
		}
		ret = append(ret, fromPath)
	}
	return
}

func FilterSelfChildDocs(paths []string) (ret []string) {
	sort.Slice(paths, func(i, j int) bool { return strings.Count(paths[i], "/") < strings.Count(paths[j], "/") })

	dirs := map[string]string{}
	for _, fromPath := range paths {
		dir := strings.TrimSuffix(fromPath, ".sy")
		existParent := false
		for d := range dirs {
			if strings.HasPrefix(fromPath, d) {
				existParent = true
				break
			}
		}
		if existParent {
			continue
		}
		dirs[dir] = fromPath
		ret = append(ret, fromPath)
	}
	return
}

func FileURLToLocalPath(fileURL string) string {
	if len(fileURL) < 7 || strings.ToLower(fileURL[:7]) != "file://" {
		return ""
	}
	p := fileURL[7:]
	if gulu.OS.IsWindows() && strings.Contains(p, ":") {

		p = strings.TrimLeft(p, "/")
	}
	if strings.Contains(p, "?") {

		p = p[:strings.Index(p, "?")]
	}
	if unescaped, err := url.PathUnescape(p); err == nil && unescaped != p {
		// `Convert network images/assets to local` supports URL-encoded local file names
		p = unescaped
	}
	return p
}

func IsAssetLinkDest(dest []byte, includeServePath bool) bool {
	return bytes.HasPrefix(dest, []byte("assets/")) ||
		(includeServePath && (bytes.HasPrefix(dest, []byte("emojis/")) ||
			bytes.HasPrefix(dest, []byte("plugins/")) ||
			bytes.HasPrefix(dest, []byte("public/")) ||
			bytes.HasPrefix(dest, []byte("widgets/"))))
}

var (
	ScribliAssetsImage = []string{".apng", ".ico", ".cur", ".jpg", ".jpe", ".jpeg", ".jfif", ".pjp", ".pjpeg", ".png", ".gif", ".webp", ".bmp", ".svg", ".avif"}
	ScribliAssetsAudio = []string{".mp3", ".wav", ".ogg", ".m4a", ".flac"}
	ScribliAssetsVideo = []string{".mov", ".weba", ".mkv", ".mp4", ".webm"}
)

func IsPossiblyImage(assetPath string) bool {
	ext := strings.ToLower(filepath.Ext(assetPath))
	if "" != ext {
		return gulu.Str.Contains(ext, ScribliAssetsImage)
	}

	if strings.HasPrefix(assetPath, "https://") || strings.HasPrefix(assetPath, "http://") {

		return true
	}

	if filePath := FileURLToLocalPath(assetPath); filePath != "" {
		m, ok := GetMimeTypeByPath(filePath)
		if !ok {
			return false
		}
		return gulu.Str.Contains(m.Extension(), ScribliAssetsImage)
	}

	if IsAssetLinkDest([]byte(assetPath), true) {
		filePath := filepath.Join(DataDir, assetPath)
		m, ok := GetMimeTypeByPath(filePath)
		if !ok {
			return false
		}
		return gulu.Str.Contains(m.Extension(), ScribliAssetsImage)
	}
	return false
}

func IsDisplayableAsset(p string) bool {
	ext := strings.ToLower(filepath.Ext(p))
	if "" == ext {
		return false
	}
	if gulu.Str.Contains(ext, ScribliAssetsImage) {
		return true
	}
	if gulu.Str.Contains(ext, ScribliAssetsAudio) {
		return true
	}
	if gulu.Str.Contains(ext, ScribliAssetsVideo) {
		return true
	}
	return false
}

func GetAbsPathInWorkspace(relPath string) (string, error) {
	workspace := resolveNamespaceAlias(WorkspaceDir)
	if workspace == deviceNamespacePath {
		return "", os.ErrPermission
	}
	absPath := resolveNamespaceAlias(filepath.Join(workspace, relPath))
	if absPath == deviceNamespacePath {
		return "", os.ErrPermission
	}
	absPath = filepath.Clean(absPath)
	if workspace == absPath {
		return absPath, nil
	}

	if gulu.File.IsSubPath(workspace, absPath) {
		return absPath, nil
	}
	return "", os.ErrPermission
}

func IsAbsPathInWorkspace(absPath string) bool {
	absPath = resolveNamespaceAlias(absPath)
	root := resolveNamespaceAlias(WorkspaceDir)
	if absPath == deviceNamespacePath || root == deviceNamespacePath || !filepath.IsAbs(absPath) || !filepath.IsAbs(root) {
		return false
	}
	return pathWithin(ResolveLongestExistingParent(root), ResolveLongestExistingParent(absPath))
}

func IsWorkspaceDir(dir string) bool {
	conf := filepath.Join(dir, "conf", "conf.json")
	data, err := os.ReadFile(conf)
	if nil != err {
		return false
	}
	return strings.Contains(string(data), "kernelVersion")
}

// IsPartitionRootPath checks if the given path is a partition root path.
func IsPartitionRootPath(path string) bool {
	if path == "" {
		return false
	}

	// Clean the path to remove any trailing slashes
	cleanPath := filepath.Clean(path)

	// Check if the path is the root path based on the operating system
	if runtime.GOOS == "windows" {
		// On Windows, root paths are like "C:\", "D:\", etc.
		return len(cleanPath) == 3 && cleanPath[1] == ':' && cleanPath[2] == '\\'
	}

	// On Unix-like systems, the root path is "/"
	return cleanPath == "/"
}

//

func IsSensitivePath(p string) bool {
	if p == "" {
		return false
	}
	p = resolveNamespaceAlias(p)
	if p == deviceNamespacePath {
		return true
	}
	if isSensitivePath(p) {
		return true
	}

	resolved := ResolveLongestExistingParent(p)
	if resolved != p {
		if isSensitivePath(resolved) {
			return true
		}
	}
	return false
}

func isSensitivePath(p string) bool {
	toCheckPathLower := filepath.Clean(strings.ToLower(p))
	toCheckNameLower := filepath.Base(toCheckPathLower)
	workspace := resolveNamespaceAlias(WorkspaceDir)
	if filepath.IsAbs(workspace) && !pathWithin(workspace, p) {
		workspace = ResolveLongestExistingParent(workspace)
	}

	if !pathWithin(workspace, p) {

		prefixes := []string{
			"/.",
			"/etc",
			"/root",
			"/var",
			"/proc",
			"/sys",
			"/run",
			"/bin",
			"/boot",
			"/dev",
			"/lib",
			"/srv",
			"/tmp",
			"/usr",
			"/opt",
			"/sbin",
		}
		for _, pre := range prefixes {
			if strings.HasPrefix(toCheckPathLower, pre) {
				return true
			}
		}

		winPrefixes := []string{
			`c:\windows\system32`,
			`c:\windows\system`,
		}
		for _, wp := range winPrefixes {
			if strings.HasPrefix(toCheckPathLower, strings.ToLower(wp)) {
				return true
			}
		}

		startMenuPrefixes := []string{
			strings.ToLower(filepath.Join(os.Getenv("APPDATA"), "Microsoft", "Windows", "Start Menu")),
			strings.ToLower(filepath.Join(os.Getenv("ProgramData"), "Microsoft", "Windows", "Start Menu")),
		}
		for _, sp := range startMenuPrefixes {
			if strings.HasPrefix(toCheckPathLower, sp) {
				return true
			}
		}
	}

	workspaceConfPrefix := strings.ToLower(filepath.Join(workspace, "conf"))
	if pathWithin(workspaceConfPrefix, toCheckPathLower) {
		return true
	}

	workspaceTempExportPrefix := strings.ToLower(filepath.Join(workspace, "temp", "export"))
	workspaceTempPrefix := strings.ToLower(filepath.Join(workspace, "temp"))
	if pathWithin(workspaceTempPrefix, toCheckPathLower) && !pathWithin(workspaceTempExportPrefix, toCheckPathLower) {
		return true
	}

	home := resolveNamespaceAlias(HomeDir)
	if filepath.IsAbs(home) && !pathWithin(home, p) {
		home = ResolveLongestExistingParent(home)
	}
	homePrefixes := []string{
		strings.ToLower(filepath.Join(home, ".ssh")),
		strings.ToLower(filepath.Join(home, ".config")),
		strings.ToLower(filepath.Join(home, ".bashrc")),
		strings.ToLower(filepath.Join(home, ".zshrc")),
		strings.ToLower(filepath.Join(home, ".profile")),
		strings.ToLower(filepath.Join(home, ".git-credentials")),
		strings.ToLower(filepath.Join(home, ".netrc")),
		strings.ToLower(filepath.Join(home, ".pgpass")),
		strings.ToLower(filepath.Join(home, ".kube")),
		strings.ToLower(filepath.Join(home, ".docker")),
		strings.ToLower(filepath.Join(home, ".gnupg")),
		strings.ToLower(filepath.Join(home, ".aws")),
		strings.ToLower(filepath.Join(home, ".azure")),
		strings.ToLower(filepath.Join(home, ".npmrc")),
		strings.ToLower(filepath.Join(home, ".pypirc")),
	}
	for _, hp := range homePrefixes {
		if strings.HasPrefix(toCheckPathLower, hp) {
			return true
		}
	}

	namePrefixes := []string{
		strings.ToLower("credentials"),
		strings.ToLower("id_"),
	}
	for _, np := range namePrefixes {
		if strings.HasPrefix(toCheckNameLower, np) {
			return true
		}
	}
	return false
}

func ResolveLongestExistingParent(absPath string) string {
	cleaned := filepath.Clean(absPath)
	dir := cleaned
	for {
		if _, err := os.Lstat(dir); err == nil {
			break
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return cleaned
		}
		dir = parent
	}
	if dir == cleaned {
		if resolved, err := ResolveRealPath(cleaned); err == nil {
			return resolved
		}
		return cleaned
	}
	if dir == "/" || dir == "." {
		return cleaned
	}
	resolvedDir, err := ResolveRealPath(dir)
	if err != nil {
		return cleaned
	}
	remaining := strings.TrimPrefix(cleaned, dir)
	return resolvedDir + remaining
}

const deviceNamespacePath = "\x00"

func resolveNamespaceAlias(p string) string {
	if runtime.GOOS != "windows" || p == "" {
		return p
	}
	p = strings.ReplaceAll(p, "/", `\`)
	for _, prefix := range []string{`\\?`, `\\.`, `\??`} {
		if p != prefix && !strings.HasPrefix(p, prefix+`\`) {
			continue
		}
		if len(p) <= len(prefix)+1 {
			return deviceNamespacePath
		}
		rest := p[len(prefix)+1:]
		switch {
		case len(rest) >= 3 && isASCIILetter(rest[0]) && rest[1] == ':' && rest[2] == '\\':
			p = rest
		case len(rest) >= 4 && strings.EqualFold(rest[:4], `UNC\`):
			parts := strings.SplitN(rest[4:], `\`, 3)
			if len(parts) < 2 {
				return deviceNamespacePath
			}
			for _, part := range parts[:2] {
				if part == "" || part == "." || part == ".." || strings.ContainsAny(part, `<>:"|?*`) {
					return deviceNamespacePath
				}
			}
			p = `\\` + rest[4:]
		default:
			return deviceNamespacePath
		}
		break
	}
	cleaned := filepath.Clean(p)
	if strings.HasPrefix(cleaned, `\\`) {
		if drive, prefixLen := localAdminShareDrive(cleaned); drive != "" {
			rest := cleaned[2+prefixLen:]
			if !strings.HasPrefix(rest, `\`) {
				rest = `\` + rest
			}
			return drive + rest
		}
	}
	return cleaned
}

func localAdminShareDrive(p string) (string, int) {
	rest := p[2:]
	sep := strings.Index(rest, `\`)
	if sep < 0 {
		return "", 0
	}
	host := rest[:sep]
	rest = rest[sep+1:]
	share := rest
	if i := strings.Index(rest, `\`); i >= 0 {
		share = rest[:i]
	}
	if len(share) != 2 || share[1] != '$' || !isASCIILetter(share[0]) {
		return "", 0
	}
	if !strings.EqualFold(host, "localhost") {
		hostname, err := os.Hostname()
		if err != nil || hostname == "" || !strings.EqualFold(host, hostname) {
			return "", 0
		}
	}
	return strings.ToUpper(share[:1]) + ":", sep + 1 + len(share)
}

func isASCIILetter(b byte) bool {
	return 'a' <= b && b <= 'z' || 'A' <= b && b <= 'Z'
}

func pathWithin(root, p string) bool {
	if root == "" || p == "" {
		return false
	}
	if runtime.GOOS == "windows" {
		root, p = strings.ToLower(root), strings.ToLower(p)
	}
	rel, err := filepath.Rel(root, p)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}
