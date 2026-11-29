import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { BucketInfo } from './vault.service';

/**
 * 后端规则集（桶）点选器：共享规则「新建」与「编辑」共用。
 * 组件内部持有搜索关键词；已选集合与刷新动作由父组件传入/接收。
 */
@Component({
  selector: 'app-bucket-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="shp-picker">
      <div class="shp-picker-hd">
        <b>从后端规则集选</b>
        <span class="dim small">{{ buckets().length }} 个桶</span>
        <span class="spacer"></span>
        <input
          class="shp-picker-q"
          type="search"
          [value]="query()"
          (input)="query.set($any($event.target).value)"
          placeholder="搜索规则集…"
        />
        <button class="mini" type="button" (click)="refresh.emit()" title="重新拉取 NAS 规则桶清单">刷新</button>
      </div>
      @if (error()) {
        <div class="dim small shp-picker-err">没拉到后端规则集（{{ error() }}）—— 可以直接在下面手动填 tag。</div>
      } @else if (!buckets().length) {
        <div class="dim small">正在读取后端规则集…</div>
      } @else {
        <div class="shp-picker-list">
          @for (b of filtered(); track b.name) {
            <button
              type="button"
              class="shp-bucket"
              [class.on]="selectedSet().has(b.name)"
              (click)="toggle.emit(b.name)"
              [title]="b.name + (b.srsSize ? '（已编译 .srs）' : '（只有 .json，未编译）')"
            >{{ b.name }}</button>
          } @empty {
            <span class="dim small">没有匹配「{{ query() }}」的规则集</span>
          }
        </div>
        <div class="dim small shp-picker-tip">点一下加入，再点移除；绿色 = 已选。也可以在下面手动填。</div>
      }
    </div>
  `,
})
export class BucketPicker {
  readonly buckets = input.required<BucketInfo[]>();
  readonly error = input<string>('');
  readonly selected = input.required<readonly string[]>();
  readonly toggle = output<string>();
  readonly refresh = output<void>();

  readonly query = signal('');
  readonly selectedSet = computed(() => new Set(this.selected()));
  readonly filtered = computed(() => {
    const q = this.query().trim().toLowerCase();
    const all = this.buckets();
    return q ? all.filter((b) => b.name.toLowerCase().includes(q)) : all;
  });
}
