import React, { useRef } from 'react';
import { Badge, message } from 'antd';
import dayjs from 'dayjs';
import clsx from 'clsx';
import { useBoolean, useLongPress, useRequest } from 'ahooks';
import { RiRefreshLine, RiSettingsLine, RiAppsLine } from 'react-icons/ri';
import CustomDrawer from '@/components/CustomDrawer';
import {
  useFreshFunds,
  useFreshZindexs,
  useFreshQuotations,
  useFreshStocks,
  useFreshCoins,
  useAppSelector,
  useIpcRendererListener,
  useFreshAll,
  useAIImportFunds,
} from '@/utils/hooks';
import * as Utils from '@/utils';
import * as Enums from '@/utils/enums';
import styles from './index.module.css';
import { FundsImportContentRef } from '@/components/Toolbar/FundsImportContent';

const AppCenterContent = React.lazy(() => import('@/components/Toolbar/AppCenterContent'));
const SettingContent = React.lazy(() => import('@/components/Toolbar/SettingContent'));
const FundsImportContent = React.lazy(() => import('@/components/Toolbar/FundsImportContent'));

export interface ToolBarProps {}

const iconSize = { height: 18, width: 18 };
const { ipcRenderer, dialog, clipboard } = window.contextModules.electron;
const { readFile } = window.contextModules.io;

const ToolBar: React.FC<ToolBarProps> = () => {
  const fundsImportRef = useRef<FundsImportContentRef>(null);
  const freshRef = useRef<HTMLDivElement>(null);
  const updateInfo = useAppSelector((state) => state.updater.updateInfo);
  const tabsActiveKey = useAppSelector((state) => state.tabs.activeKey);

  // 当前标签页是否正在刷新，用于刷新图标转圈提示
  const fundsLoading = useAppSelector((state) => state.fund.fundsLoading);
  const zindexsLoading = useAppSelector((state) => state.zindex.zindexsLoading);
  const quotationsLoading = useAppSelector((state) => state.quotation.quotationsLoading);
  const stocksLoading = useAppSelector((state) => state.stock.stocksLoading);
  const coinsLoading = useAppSelector((state) => state.coin.coinsLoading);

  const refreshing = (() => {
    switch (tabsActiveKey) {
      case Enums.TabKeyType.Fund:
        return fundsLoading;
      case Enums.TabKeyType.Zindex:
        return zindexsLoading;
      case Enums.TabKeyType.Quotation:
        return quotationsLoading;
      case Enums.TabKeyType.Stock:
        return stocksLoading;
      case Enums.TabKeyType.Coin:
        return coinsLoading;
      default:
        return false;
    }
  })();

  const freshFunds = useFreshFunds();
  const freshZindexs = useFreshZindexs();
  const freshQuotations = useFreshQuotations();
  const freshStocks = useFreshStocks();
  const freshCoins = useFreshCoins();

  const [openSupport, { setTrue: setOpenSupportTrue, setFalse: setOpenSupportFalse }] = useBoolean(false);
  const [showSettingContent, { setTrue: openSettingContent, setFalse: closeSettingContent }] = useBoolean(false);
  const [showAppCenterDrawer, { setTrue: openAppCenterDrawer, setFalse: closeAppCenterDrawer }] = useBoolean(false);
  const [showFundsImportContent, { setTrue: openFundsImportContent, setFalse: closeFundsImportContent }] = useBoolean(false);

  useIpcRendererListener('support-author', (e) => {
    try {
      ipcRenderer.invoke('set-menubar-visible', true);
      setOpenSupportTrue();
      openSettingContent();
    } catch {}
  });

  const { aiParseFunds, loading: importFundsLoading, funds: importFundsData, setFunds: setImportFundsData } = useAIImportFunds();
  const { runAsync: runMergeFunds, loading: mergeFundsLoading } = useRequest(async () => fundsImportRef.current?.mergeFunds(), {
    manual: true,
  });
  useIpcRendererListener('ai-funds-import', async (e) => {
    try {
      if (importFundsLoading || mergeFundsLoading) return;
      const { filePaths, canceled } = await dialog.showOpenDialog({
        title: '选择图片',
        filters: [{ name: '', extensions: ['jpg', 'png', 'jpeg', 'webp'] }],
      });
      const filePath = filePaths[0];
      if (canceled || !filePath) {
        return;
      }
      const fmt = filePath.split('.').pop() || 'png';
      const data = await readFile(filePath);
      const img = await Utils.ToBase64(new Blob([data], { type: `image/${fmt}` }));
      const res = await aiParseFunds(img);

      if (res) {
        await ipcRenderer.invoke('set-menubar-visible', true);
        openFundsImportContent();
      }
    } catch (e) {
      dialog.showMessageBox({
        type: 'info',
        title: `导入失败`,
        message: `导入基金失败:${e}`,
      });
    }
  });

  useIpcRendererListener('clipboard-funds-import', async (e: Electron.IpcRendererEvent, data) => {
    try {
      if (importFundsLoading || mergeFundsLoading) return;
      const text = await clipboard.readText();
      if (text) {
        const json: any[] = JSON.parse(text);
        setImportFundsData(json);
        await ipcRenderer.invoke('set-menubar-visible', true);
        openFundsImportContent();
      }
    } catch (e) {
      dialog.showMessageBox({
        type: 'info',
        title: `解析失败`,
        message: `请检查JSON格式:${e}`,
      });
    }
  });

  const fresh = async () => {
    if (refreshing) return;
    try {
      switch (tabsActiveKey) {
        case Enums.TabKeyType.Fund: {
          const stat = await freshFunds();
          if (!stat) return;
          if (stat.total && !stat.loaded) {
            message.error('更新失败，已保留原有数据，请检查网络后重试');
            return;
          }
          const time = dayjs().format('HH:mm:ss');
          const coverage = `${stat.valued}/${stat.total} 只提供盘中估值`;
          if (stat.loaded < stat.total) {
            message.warning(`已更新 ${time} · ${stat.loaded}/${stat.total} 只获取成功 · ${coverage}`);
          } else {
            message.success(`已更新 ${time} · ${coverage}`);
          }
          break;
        }
        case Enums.TabKeyType.Zindex:
          await freshZindexs();
          break;
        case Enums.TabKeyType.Quotation:
          await freshQuotations();
          break;
        case Enums.TabKeyType.Stock: {
          const stat = await freshStocks();
          if (!stat) return;
          if (stat.total && !stat.loaded) {
            message.error('股票更新失败，已保留原有数据，请查看终端或日志中的 [http] 错误');
          } else if (stat.loaded < stat.total) {
            message.warning(`股票已更新 ${stat.loaded}/${stat.total} 只，其余保留原有数据`);
          } else {
            message.success(`股票已更新 ${dayjs().format('HH:mm:ss')} · ${stat.loaded} 只获取成功`);
          }
          break;
        }
        case Enums.TabKeyType.Coin:
          await freshCoins();
          break;
      }
    } catch {
      message.error('更新失败，请检查网络后重试');
    }
  };

  const freshAll = useFreshAll();

  useLongPress(freshAll, freshRef, {
    onClick: fresh,
  });

  return (
    <div className={styles.content}>
      <div className={clsx(styles.bar, 'max-content')}>
        <RiAppsLine style={{ ...iconSize }} onClick={openAppCenterDrawer} />
        <div ref={freshRef}>
          <RiRefreshLine className={clsx({ [styles.spinning]: refreshing })} style={{ ...iconSize }} />
        </div>
        <Badge dot={!!updateInfo.version}>
          <RiSettingsLine style={{ ...iconSize }} onClick={openSettingContent} />
        </Badge>
        <CustomDrawer show={showAppCenterDrawer}>
          <AppCenterContent
            onClose={closeAppCenterDrawer}
            onEnter={() => {
              freshAll();
              closeAppCenterDrawer();
            }}
          />
        </CustomDrawer>
        <CustomDrawer className={styles.themeWrapper} show={showSettingContent}>
          <SettingContent
            openSupport={openSupport}
            themeWrapperClass={styles.themeWrapper}
            onClose={() => {
              setOpenSupportFalse();
              closeSettingContent();
            }}
            onEnter={() => {
              setOpenSupportFalse();
              closeSettingContent();
            }}
          />
        </CustomDrawer>
        <CustomDrawer show={showFundsImportContent}>
          <FundsImportContent
            ref={fundsImportRef}
            loading={importFundsLoading || mergeFundsLoading}
            funds={importFundsData}
            onClose={closeFundsImportContent}
            onEnter={async () => {
              await runMergeFunds();
              freshFunds();
              closeFundsImportContent();
            }}
          />
        </CustomDrawer>
      </div>
    </div>
  );
};

export default ToolBar;
