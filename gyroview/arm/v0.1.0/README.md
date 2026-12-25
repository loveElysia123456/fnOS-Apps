# 全景素材查看器 · GyroView for fnOS ARM v0.1.0

这是基于 v1.0.1 的 ARM 测试版，应用 ID 为 `gyroview-fnos`。

## 从源码打包

需要 Python 3.12，无需 x86_64 安装包或其他依赖。在本目录运行

```bash
python3 build.py
```

输出文件为 `dist/gyroview-fnos-v0.1.0-arm-test.fpk`。在飞牛 ARM 设备上使用应用中心手动安装，需要 fnOS 1.2.0401 或以上版本和 Python 3。电脑端通过 HTTPS 使用支持 WebCodecs 的浏览器打开。

- `fpk/app/server.py` 提供素材读取服务。
- `fpk/app/www/` 包含网页、播放器及上游 MIT 许可。`player.js` 是已打包的浏览器代码。
- `fpk/app/ui/` 和 `fpk/cmd/` 包含桌面入口、文件关联及应用生命周期脚本。
- `layout.json` 记录归档顺序、权限和时间戳。增加文件时请同步更新清单。

打包脚本会重新计算应用校验值。若已存在不同的输出文件，请先移走旧文件再打包。

## 复现旧版发布包

从源码打包会重新压缩应用，压缩结果可能与发布包不同。如需保留原始压缩数据，请下载 [x86_64 v1.0.1 原包](https://github.com/loveElysia123456/fnOS-Apps/releases/download/gyroview-v1.0.1/gyroview-fnos-v1.0.1.fpk)，在本目录运行 `python3 convert.py gyroview-fnos-v1.0.1.fpk`。结果保存在 `original/` 目录。
