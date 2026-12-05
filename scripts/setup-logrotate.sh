#!/usr/bin/env bash
# 为 codearts2api 的 append 日志配置 logrotate（幂等，可重复执行）。
#
# 背景：systemd 单元用 `StandardOutput/StandardError=append:<文件>` 把日志写到
#   /www/wwwlogs/codearts2api/{out,err}.log。这种方式**不会自动轮转**，长期运行会无界
#   增长，最终可能把磁盘写满（ENOSPC 会连带触发服务异常/重建失败）。本脚本安装一份
#   logrotate 规则：每日或超过 maxsize 时轮转、压缩、只保留最近 N 份。
#
# 为什么用 copytruncate：systemd 持有 append 文件的文件描述符（O_APPEND），简单的 rename
#   轮转会让 systemd 继续往改名后的旧文件写、磁盘不释放；copytruncate 先复制再原地截断，
#   对 O_APPEND 的 fd 安全（截断后仍从 0 起追加）。
#
# 用法：sudo bash scripts/setup-logrotate.sh [日志目录] [轮转份数]
#   例：sudo bash scripts/setup-logrotate.sh /www/wwwlogs/codearts2api 14
set -euo pipefail

LOG_DIR="${1:-/www/wwwlogs/codearts2api}"
KEEP="${2:-14}"

if [[ $(id -u) != 0 ]]; then echo "需要 root 运行（写 /etc/logrotate.d）" >&2; exit 1; fi
command -v logrotate >/dev/null || { echo "缺少 logrotate：apt-get install -y logrotate" >&2; exit 1; }
[[ -d "$LOG_DIR" ]] || { echo "日志目录不存在：$LOG_DIR" >&2; exit 1; }

# 日志文件属主（用于 logrotate 的 su 指令，避免因权限跳过）。
OWNER="$(stat -c %U "$LOG_DIR" 2>/dev/null || echo www)"
GROUP="$(stat -c %G "$LOG_DIR" 2>/dev/null || echo "$OWNER")"

CONF=/etc/logrotate.d/codearts2api
echo "[1/3] 写入 $CONF（目录=$LOG_DIR 保留=$KEEP 属主=$OWNER:$GROUP）"
cat >"$CONF" <<EOF
# 由 scripts/setup-logrotate.sh 生成。systemd append 日志用 copytruncate 轮转。
$LOG_DIR/*.log {
    daily
    rotate $KEEP
    maxsize 50M
    missingok
    notifempty
    compress
    delaycompress
    copytruncate
    su $OWNER $GROUP
}
EOF
chmod 0644 "$CONF"

echo "[2/3] 校验配置语法"
# -d 为 dry-run：只解析并打印将执行的动作，不实际轮转。
logrotate -d "$CONF" 2>&1 | grep -E "error|considering log|log needs" | head -20 || true

echo "[3/3] 开启 logrotate 定时器（若系统用 systemd timer）"
if systemctl list-unit-files 2>/dev/null | grep -q '^logrotate.timer'; then
  systemctl enable --now logrotate.timer >/dev/null 2>&1 || true
  echo "logrotate.timer: $(systemctl is-active logrotate.timer)"
fi

echo "完成。当前日志占用："
du -sh "$LOG_DIR"/*.log 2>/dev/null || true
