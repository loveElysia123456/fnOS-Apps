# 全景素材查看器 · GyroView for fnOS ARM v2.0.0

应用 ID 为 `gyroview-arm`，桌面入口为「全景素材查看器 2.0」。与旧 ARM 测试版的应用 ID 不同，请按独立应用处理，首次使用需授权素材目录。

## 从源码打包

需要 Python 3.12，无需 x86_64 安装包或其他依赖。在本目录运行

```bash
python3 build.py
```

输出文件为 `dist/gyroview-fnos-v2.0.0-arm.fpk`。在飞牛 ARM 设备上使用应用中心手动安装，需要 fnOS 1.2.0401 或以上版本和 Python 3。电脑端通过 HTTPS 使用支持 WebCodecs 的浏览器打开。

- `fpk/app/server.py` 提供素材读取服务。
- `fpk/app/www/` 包含网页、播放器及上游 MIT 许可。`player.js` 是已打包的浏览器代码。
- `fpk/app/ui/` 和 `fpk/cmd/` 包含桌面入口、文件关联及应用生命周期脚本。
- `layout.json` 记录归档顺序、权限和时间戳。增加文件时请同步更新清单。

打包脚本会重新计算应用校验值。若已存在不同的输出文件，请先移走旧文件再打包。
