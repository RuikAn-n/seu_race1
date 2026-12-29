//go:build windows

package main

import (
	"bufio"
	"fmt"
	"io/fs"
	"mime"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

func openBrowser(url string) error {
	for _, program := range []string{"Microsoft/Edge/Application/msedge.exe", "Google/Chrome/Application/chrome.exe"} {
		for _, key := range []string{"ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"} {
			dir := os.Getenv(key)
			if dir == "" {
				continue
			}
			file := filepath.Join(dir, program)
			if _, err := os.Stat(file); err == nil {
				if err = exec.Command(file, "--new-window", url).Start(); err == nil {
					return nil
				}
			}
		}
	}
	return exec.Command(filepath.Join(os.Getenv("SystemRoot"), "System32", "rundll32.exe"), "url.dll,FileProtocolHandler", url).Start()
}

func run() error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	root, err := os.OpenRoot(filepath.Join(filepath.Dir(exe), "程序资源"))
	if err != nil {
		return fmt.Errorf("找不到程序资源，请完整解压文件夹。%w", err)
	}
	defer root.Close()
	for _, file := range []string{"index.html", "bank/GeneralUser-GS.sf2", "bank/processor.js", "models/hand_landmarker.task"} {
		if info, err := root.Stat(file); err != nil || info.Size() == 0 {
			return fmt.Errorf("缺少资源 %s，请检查解压结果。", file)
		}
	}
	for ext, typ := range map[string]string{".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".flac": "audio/flac", ".sf2": "application/octet-stream"} {
		mime.AddExtensionType(ext, typ)
	}
	ln, err := net.Listen("tcp4", "127.0.0.1:18916")
	if err != nil {
		ln, err = net.Listen("tcp4", "127.0.0.1:0")
	}
	if err != nil {
		return err
	}
	defer ln.Close()
	host := ln.Addr().String()
	addr := "http://" + host + "/"
	files := http.FileServerFS(root.FS())
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != host || (r.Method != "GET" && r.Method != "HEAD") {
			http.Error(w, "Forbidden", 403)
			return
		}
		f := strings.TrimPrefix(r.URL.Path, "/")
		if f != "" {
			if !fs.ValidPath(f) || strings.ContainsAny(f, "\\:") {
				http.NotFound(w, r)
				return
			}
			if fi, e := root.Stat(f); e != nil || !fi.Mode().IsRegular() {
				http.NotFound(w, r)
				return
			}
		}
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
		w.Header().Set("Permissions-Policy", "camera=(self), microphone=()")
		files.ServeHTTP(w, r)
	})
	srv := &http.Server{Handler: handler, ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 30 * time.Second}
	fmt.Println("  模拟指挥    /    AFTER HOURS      ·      WINDOWS V1")
	fmt.Println("\n  " + addr)
	fmt.Println("\n  选择「Windows 大乐队」，点击「开始循环」。")
	fmt.Println("  只用本机合成时，可以拒绝 MIDI 权限。")
	fmt.Println("\n  演奏时请保留此窗口。结束后关闭网页，再回到这里按回车退出。")
	if len(os.Args) < 2 || os.Args[1] != "--test-server" {
		if e := openBrowser(addr); e != nil {
			fmt.Println("  请复制上方地址到 Edge 或 Chrome。")
		}
	}
	go func() {
		bufio.NewReader(os.Stdin).ReadString('\n')
		srv.Close()
	}()
	err = srv.Serve(ln)
	if err == http.ErrServerClosed {
		return nil
	}
	return err
}

func main() {
	syscall.NewLazyDLL("kernel32.dll").NewProc("SetConsoleOutputCP").Call(65001)
	if err := run(); err != nil {
		fmt.Println(err, "\n按回车退出")
		bufio.NewReader(os.Stdin).ReadString('\n')
		os.Exit(1)
	}
}
