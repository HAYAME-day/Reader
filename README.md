# 📖 Reading Nest 部署指南

## 1. 上传到服务器

把 `reading-app` 整个文件夹传到你的 ECS 上，比如放在 `/opt/reading-app`：

```bash
scp -r reading-app root@你的服务器:/opt/reading-app
```

## 2. 安装依赖

```bash
cd /opt/reading-app
npm install
```

## 3. 设置密码 & 启动

用 systemd 管理（跟你酒馆的方式一样）：

```bash
sudo nano /etc/systemd/system/reading-app.service
```

写入：

```ini
[Unit]
Description=Reading Nest
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/reading-app
ExecStart=/usr/bin/node server.js
Environment=PORT=3456
Environment=READING_PASSWORD=你的密码写这里
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

然后：

```bash
sudo systemctl daemon-reload
sudo systemctl enable reading-app
sudo systemctl start reading-app
```

## 4. Nginx 反代

在你的 nginx 配置里加一个 server block（或者在已有的里加 location）：

```nginx
server {
    listen 你选的端口;
    server_name _;
    client_max_body_size 50M;

    location / {
        proxy_pass http://127.0.0.1:3456;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
```

```bash
sudo nginx -t
sudo nginx -s reload
```

## 5. 用起来

浏览器打开 `http://你的服务器IP:端口`，输入密码，开始上传小说。

## 常用命令

```bash
# 查看状态
sudo systemctl status reading-app

# 看日志
sudo journalctl -u reading-app -f

# 重启
sudo systemctl restart reading-app
```
