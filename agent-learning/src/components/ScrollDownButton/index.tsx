// 向下滚动按钮
import { DownOutlined } from '@ant-design/icons';
import styles from './index.module.less';

const ScrollDownButton = ({ className, onClick }: { className: string; onClick: () => void }) => {
  return <button type="button" className={`${styles.jumpToBottomBtn} ${className}`}
    aria-label="回到底部" title="回到底部" onClick={onClick}>
    <DownOutlined />
  </button>
}

export default ScrollDownButton
